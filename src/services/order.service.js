import crypto from 'node:crypto';
import path from 'node:path';
import orderRepository from '../repositories/order.repository.js';
import deliveryRepository from '../repositories/delivery.repository.js';
import userRepository from '../repositories/user.repository.js';
import logger from '../config/logger.js';
import { removeFile } from '../utils/file.utils.js';
import {
  AppError,
  OrderNotFoundError,
  UserNotFoundError,
  InvalidStatusError,
  InvalidPriorityError,
  MissingFieldsError,
  ValidationError,
  InvalidStatusTransitionError,
  NoFieldsToUpdateError,
  OrderNotModifiableError,
} from '../errors/index.js';
import { pick, parsePagination, buildPagination } from '../utils/query.utils.js';
import { validateEnum } from '../utils/validation.utils.js';
import {
  ORDER_STATUS,
  ORDER_PRIORITY,
  ORDER_STATUS_TRANSITIONS,
  DELIVERY_STATUS,
  USER_ROLES,
  EDITABLE_ORDER_STATUSES,
  DELETABLE_ORDER_STATUSES,
} from '../constants/index.js';

const ADDRESS_FIELDS = ['street', 'city', 'province', 'zipCode'];
const UPDATABLE_FIELDS = ['items', 'priority', 'shippingAddress'];

const calculateTotal = (items) => items.reduce((acc, item) => acc + item.quantity * item.unitPrice, 0);
const cleanItems = (items) => items.map(({ title, quantity, unitPrice }) => ({ title, quantity, unitPrice }));
const cleanAddress = (address) => Object.fromEntries(ADDRESS_FIELDS.map((f) => [f, address[f]]));
const removeStoredFiles = (files = []) => Promise.all(files.map((file) => removeFile(path.resolve(file.path))));

const randomCode = (prefix, bytes) => `${prefix}-${crypto.randomBytes(bytes).toString('hex').toUpperCase()}`;

const validateItems = (items) => {
  if (!Array.isArray(items) || items.length === 0) {
    throw new ValidationError('El pedido debe tener al menos un ítem', { field: 'items' });
  }
  items.forEach((item, i) => {
    if (!item?.title || typeof item.title !== 'string') {
      throw new ValidationError(`El ítem ${i} necesita un título`, { field: `items[${i}].title` });
    }
    if (!Number.isInteger(item.quantity) || item.quantity < 1) {
      throw new ValidationError(`La cantidad del ítem ${i} debe ser un entero mayor a 0`, {
        field: `items[${i}].quantity`,
        value: item.quantity,
      });
    }
    if (typeof item.unitPrice !== 'number' || item.unitPrice < 0) {
      throw new ValidationError(`El precio del ítem ${i} debe ser un número mayor o igual a 0`, {
        field: `items[${i}].unitPrice`,
        value: item.unitPrice,
      });
    }
  });
};

const validateAddress = (address = {}) => {
  const missing = ADDRESS_FIELDS.filter((f) => !address?.[f]).map((f) => `shippingAddress.${f}`);
  if (missing.length) throw new MissingFieldsError(missing);
};

const resolveCourier = async (courierId) => {
  const courier = await userRepository.getById(courierId);
  if (!courier) throw new UserNotFoundError(courierId);
  if (courier.role !== USER_ROLES.COURIER) {
    throw new ValidationError(`El repartidor debe ser un usuario con rol ${USER_ROLES.COURIER}`, {
      field: 'courier',
      role: courier.role,
    });
  }
  return courier;
};

const buildDeliveryChanges = async (status, delivery, courierId) => {
  if (status === ORDER_STATUS.CANCELLED) return { status: DELIVERY_STATUS.CANCELLED };

  if (status === ORDER_STATUS.CONFIRMED) {
    if (!courierId) return {};
    await resolveCourier(courierId);
    return { status: DELIVERY_STATUS.ASSIGNED, courier: courierId };
  }

  if (status === ORDER_STATUS.SHIPPED) {
    const finalCourier = courierId ?? delivery.courier;
    if (!finalCourier) {
      throw new ValidationError('Para despachar el pedido hace falta un repartidor: enviá "courier" en el body', {
        field: 'courier',
      });
    }
    if (courierId) await resolveCourier(courierId);
    return { status: DELIVERY_STATUS.IN_TRANSIT, courier: finalCourier };
  }

  return { status: DELIVERY_STATUS.DELIVERED, deliveredAt: new Date() };
};

class OrderService {
  async getOrders({ limit, page, status, priority } = {}) {
    validateEnum(status, ORDER_STATUS, InvalidStatusError);
    validateEnum(priority, ORDER_PRIORITY, InvalidPriorityError);

    const filter = {};
    if (status) filter.status = status;
    if (priority) filter.priority = priority;

    const pg = parsePagination({ limit, page });
    const { items, total } = await orderRepository.getAll({ filter, limit: pg.limit, skip: pg.skip });
    return { orders: items, pagination: buildPagination({ total, ...pg }) };
  }

  async getOrderById(id) {
    const order = await orderRepository.getById(id);
    if (!order) throw new OrderNotFoundError(id);
    return order;
  }

  async updateOrder(id, data = {}) {
    const changes = pick(data, UPDATABLE_FIELDS);
    if (Object.keys(changes).length === 0) throw new NoFieldsToUpdateError(UPDATABLE_FIELDS);
    if (changes.items !== undefined) validateItems(changes.items);
    if (changes.shippingAddress !== undefined) validateAddress(changes.shippingAddress);
    validateEnum(changes.priority, ORDER_PRIORITY, InvalidPriorityError);

    const order = await orderRepository.getById(id);
    if (!order) throw new OrderNotFoundError(id);
    if (!EDITABLE_ORDER_STATUSES.includes(order.status)) {
      throw new OrderNotModifiableError(order.code, order.status, 'editar', EDITABLE_ORDER_STATUSES);
    }

    const update = {};
    if (changes.items) {
      update.items = cleanItems(changes.items);
      update.total = calculateTotal(changes.items);
    }
    if (changes.shippingAddress) update.shippingAddress = cleanAddress(changes.shippingAddress);
    if (changes.priority) update.priority = changes.priority;

    const updated = await orderRepository.update(id, update);
    logger.info(`Pedido ${order.code} actualizado: ${Object.keys(update).join(', ')}`);
    return updated;
  }

  async deleteOrder(id) {
    const order = await orderRepository.getById(id);
    if (!order) throw new OrderNotFoundError(id);
    if (!DELETABLE_ORDER_STATUSES.includes(order.status)) {
      throw new OrderNotModifiableError(order.code, order.status, 'eliminar', DELETABLE_ORDER_STATUSES);
    }

    const delivery = await deliveryRepository.deleteByOrder(id);
    await orderRepository.delete(id);
    await removeStoredFiles([...(order.receipts ?? []), ...(delivery?.receipts ?? [])]);

    logger.info(`Pedido ${order.code} eliminado junto con su entrega`);
  }

  async updateOrderStatus(id, data = {}) {
    const { status, courier } = data;
    if (status === undefined) throw new MissingFieldsError(['status']);
    validateEnum(status, ORDER_STATUS, InvalidStatusError);

    const order = await orderRepository.getById(id);
    if (!order) throw new OrderNotFoundError(id);

    const allowed = ORDER_STATUS_TRANSITIONS[order.status];
    if (!allowed.includes(status)) throw new InvalidStatusTransitionError(order.status, status, allowed);

    const delivery = await deliveryRepository.getByOrder(id);
    const deliveryChanges = delivery ? await buildDeliveryChanges(status, delivery, courier) : {};

    const updatedOrder = await orderRepository.updateStatus(id, status);
    const updatedDelivery =
      delivery && Object.keys(deliveryChanges).length
        ? await deliveryRepository.update(delivery._id, deliveryChanges)
        : delivery;

    logger.info(`Pedido ${order.code}: estado ${order.status} → ${status}`);
    return { order: updatedOrder, delivery: updatedDelivery };
  }

  async createOrder(data = {}) {
    const { user: userId, items, shippingAddress, priority = ORDER_PRIORITY.NORMAL } = data;

    const missing = ['user', 'items', 'shippingAddress'].filter((f) => data[f] === undefined);
    if (missing.length) throw new MissingFieldsError(missing);
    validateItems(items);
    validateAddress(shippingAddress);
    validateEnum(priority, ORDER_PRIORITY, InvalidPriorityError);

    const user = await userRepository.getById(userId);
    if (!user) throw new UserNotFoundError(userId);
    if (user.role !== USER_ROLES.USER) {
      throw new ValidationError(`Solo los usuarios con rol ${USER_ROLES.USER} pueden tener pedidos`, {
        field: 'user',
        role: user.role,
      });
    }

    const orderData = {
      code: randomCode('ORD', 4),
      user: userId,
      items: cleanItems(items),
      total: calculateTotal(items),
      status: ORDER_STATUS.PENDING,
      priority,
      shippingAddress: cleanAddress(shippingAddress),
    };

    try {
      const order = await orderRepository.create(orderData);
      const delivery = await deliveryRepository.create({
        trackingCode: randomCode('SN', 5),
        order: order._id,
        status: DELIVERY_STATUS.PENDING_ASSIGNMENT,
      });

      logger.info(`Pedido ${order.code} creado para el usuario ${userId} (total $${order.total}, prioridad ${priority})`);
      logger.warning(`Pedido ${order.code} sin repartidor asignado`);
      return { order, delivery };
    } catch (err) {
      if (!(err instanceof AppError)) logger.error(`Falló la creación del pedido: ${err.name} (${err.message})`);
      throw err;
    }
  }
}

export default new OrderService();
