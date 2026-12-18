import { expect } from 'chai';
import request from 'supertest';
import app from '../../src/app.js';
import { ORDER_STATUS, ORDER_PRIORITY, DELIVERY_STATUS } from '../../src/constants/index.js';
import { clearDatabase } from '../helpers/db.js';
import { expectError, expectSuccess } from '../helpers/assertions.js';
import { createUser, createCourier, createOrder, orderData, NON_EXISTENT_ID } from '../helpers/factories.js';
import { PDF, clearUploads, listUploadedFiles } from '../helpers/files.js';

describe('Envíos — flujo principal, edición, eliminación y tracking', () => {
  let client;
  let courier;

  beforeEach(async () => {
    await clearDatabase();
    await clearUploads();
    client = await createUser();
    courier = await createCourier();
  });
  after(async () => {
    await clearDatabase();
    await clearUploads();
  });

  it('flujo completo: crear → editar → confirmar → despachar → entregar → seguir', async () => {
    const created = await request(app).post('/api/orders').send(orderData(client._id));
    expectSuccess(created, 201);
    const { order, delivery } = created.body.payload;

    const edited = await request(app)
      .put(`/api/orders/${order._id}`)
      .send({ priority: ORDER_PRIORITY.URGENT, items: [{ title: 'Caja grande', quantity: 3, unitPrice: 1000 }] });
    expectSuccess(edited, 200);
    expect(edited.body.payload).to.include({ priority: ORDER_PRIORITY.URGENT, total: 3000 });

    const steps = [
      [{ status: ORDER_STATUS.CONFIRMED, courier: courier._id }, DELIVERY_STATUS.ASSIGNED],
      [{ status: ORDER_STATUS.SHIPPED }, DELIVERY_STATUS.IN_TRANSIT],
      [{ status: ORDER_STATUS.DELIVERED }, DELIVERY_STATUS.DELIVERED],
    ];
    for (const [body, deliveryStatus] of steps) {
      const res = await request(app).patch(`/api/orders/${order._id}/status`).send(body);
      expectSuccess(res, 200);
      expect(res.body.payload.order.status).to.equal(body.status);
      expect(res.body.payload.delivery.status).to.equal(deliveryStatus);

      const tracking = await request(app).get(`/api/tracking/${delivery.trackingCode}`);
      expectSuccess(tracking, 200);
      expect(tracking.body.payload.status).to.equal(deliveryStatus);
      expect(tracking.body.payload.order.status).to.equal(body.status);
    }

    const final = await request(app).get(`/api/tracking/${delivery.trackingCode.toLowerCase()}`);
    expect(final.body.payload.deliveredAt).to.be.a('string');
    expect(final.body.payload.courier).to.deep.equal({ first_name: courier.first_name, vehicle: courier.vehicle });
  });

  describe('PUT /api/orders/:oid', () => {
    it('actualiza la dirección de envío', async () => {
      const { order } = await createOrder(client._id);
      const shippingAddress = { street: 'Belgrano 456', city: 'Córdoba', province: 'Córdoba', zipCode: '5000' };
      const res = await request(app).put(`/api/orders/${order._id}`).send({ shippingAddress, status: 'DELIVERED' });
      expectSuccess(res, 200);
      expect(res.body.payload.shippingAddress).to.deep.equal(shippingAddress);
      expect(res.body.payload.status).to.equal(ORDER_STATUS.PENDING);
      expect(res.body.payload.total).to.equal(order.total);
    });

    it('sin campos editables → 400 NO_FIELDS_TO_UPDATE', async () => {
      const { order } = await createOrder(client._id);
      const res = await request(app).put(`/api/orders/${order._id}`).send({ status: 'DELIVERED' });
      expectError(res, 400, 'NO_FIELDS_TO_UPDATE');
    });

    it('ítems inválidos → 400 VALIDATION_ERROR', async () => {
      const { order } = await createOrder(client._id);
      const res = await request(app).put(`/api/orders/${order._id}`).send({ items: [] });
      expectError(res, 400, 'VALIDATION_ERROR');
    });

    it('prioridad inválida → 400 INVALID_PRIORITY', async () => {
      const { order } = await createOrder(client._id);
      const res = await request(app).put(`/api/orders/${order._id}`).send({ priority: 'MAXIMA' });
      expectError(res, 400, 'INVALID_PRIORITY');
    });

    it('un pedido ya confirmado no se puede editar → 409 ORDER_NOT_MODIFIABLE', async () => {
      const { order } = await createOrder(client._id);
      await request(app).patch(`/api/orders/${order._id}/status`).send({ status: ORDER_STATUS.CONFIRMED });
      const res = await request(app).put(`/api/orders/${order._id}`).send({ priority: ORDER_PRIORITY.LOW });
      expectError(res, 409, 'ORDER_NOT_MODIFIABLE');
      expect(res.body.error.details).to.deep.equal({ status: ORDER_STATUS.CONFIRMED, allowedStatuses: [ORDER_STATUS.PENDING] });
    });

    it('pedido inexistente → 404 ORDER_NOT_FOUND', async () => {
      const res = await request(app).put(`/api/orders/${NON_EXISTENT_ID}`).send({ priority: ORDER_PRIORITY.LOW });
      expectError(res, 404, 'ORDER_NOT_FOUND');
    });
  });

  describe('DELETE /api/orders/:oid', () => {
    it('elimina el pedido, su entrega y los archivos de sus comprobantes', async () => {
      const { order, delivery } = await createOrder(client._id);
      await request(app).post(`/api/orders/${order._id}/receipts`).attach('receipt', PDF, 'pago.pdf');
      await request(app).post(`/api/deliveries/${delivery._id}/receipts`).attach('receipt', PDF, 'firma.pdf');
      expect(await listUploadedFiles()).to.have.lengthOf(2);

      const res = await request(app).delete(`/api/orders/${order._id}`);
      expect(res.status).to.equal(204);
      expect(res.body).to.deep.equal({});

      expectError(await request(app).get(`/api/orders/${order._id}`), 404, 'ORDER_NOT_FOUND');
      expectError(await request(app).get(`/api/deliveries/${delivery._id}`), 404, 'DELIVERY_NOT_FOUND');
      expectError(await request(app).get(`/api/tracking/${delivery.trackingCode}`), 404, 'TRACKING_NOT_FOUND');
      expect(await listUploadedFiles()).to.deep.equal([]);
    });

    it('un pedido cancelado se puede eliminar', async () => {
      const { order } = await createOrder(client._id);
      await request(app).patch(`/api/orders/${order._id}/status`).send({ status: ORDER_STATUS.CANCELLED });
      const res = await request(app).delete(`/api/orders/${order._id}`);
      expect(res.status).to.equal(204);
    });

    it('un pedido despachado no se puede eliminar → 409 ORDER_NOT_MODIFIABLE', async () => {
      const { order } = await createOrder(client._id);
      await request(app).patch(`/api/orders/${order._id}/status`).send({ status: ORDER_STATUS.CONFIRMED, courier: courier._id });
      await request(app).patch(`/api/orders/${order._id}/status`).send({ status: ORDER_STATUS.SHIPPED });
      const res = await request(app).delete(`/api/orders/${order._id}`);
      expectError(res, 409, 'ORDER_NOT_MODIFIABLE');
    });

    it('pedido inexistente → 404 ORDER_NOT_FOUND', async () => {
      const res = await request(app).delete(`/api/orders/${NON_EXISTENT_ID}`);
      expectError(res, 404, 'ORDER_NOT_FOUND');
    });
  });

  describe('GET /api/tracking/:trackingCode', () => {
    it('devuelve el seguimiento sin datos personales', async () => {
      const { order, delivery } = await createOrder(client._id);
      const res = await request(app).get(`/api/tracking/${delivery.trackingCode}`);
      expectSuccess(res, 200);
      const tracking = res.body.payload;
      expect(tracking).to.have.all.keys(
        'trackingCode',
        'status',
        'estimatedDeliveryDate',
        'deliveredAt',
        'lastUpdate',
        'order',
        'destination',
        'courier'
      );
      expect(tracking).to.include({ trackingCode: delivery.trackingCode, status: DELIVERY_STATUS.PENDING_ASSIGNMENT, courier: null });
      expect(tracking.order).to.include({ code: order.code, status: ORDER_STATUS.PENDING });
      expect(tracking.destination).to.deep.equal({ city: 'Rosario', province: 'Santa Fe' });
      const raw = JSON.stringify(tracking);
      expect(raw).to.not.include(client.email);
      expect(raw).to.not.include('San Martín 123');
    });

    it('código inexistente → 404 TRACKING_NOT_FOUND', async () => {
      const res = await request(app).get('/api/tracking/SN-NOEXISTE00');
      expectError(res, 404, 'TRACKING_NOT_FOUND');
      expect(res.body.error.details).to.deep.equal({ trackingCode: 'SN-NOEXISTE00' });
    });
  });
});
