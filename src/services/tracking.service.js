import deliveryRepository from '../repositories/delivery.repository.js';
import { TrackingNotFoundError } from '../errors/index.js';

class TrackingService {
  async getTracking(trackingCode) {
    const code = String(trackingCode ?? '').trim().toUpperCase();
    const delivery = await deliveryRepository.getByTrackingCode(code);
    if (!delivery || !delivery.order) throw new TrackingNotFoundError(code);

    const { order, courier } = delivery;
    return {
      trackingCode: delivery.trackingCode,
      status: delivery.status,
      estimatedDeliveryDate: delivery.estimatedDeliveryDate ?? null,
      deliveredAt: delivery.deliveredAt ?? null,
      lastUpdate: delivery.updatedAt,
      order: {
        code: order.code,
        status: order.status,
        priority: order.priority,
        createdAt: order.createdAt,
      },
      destination: {
        city: order.shippingAddress?.city,
        province: order.shippingAddress?.province,
      },
      courier: courier ? { first_name: courier.first_name, vehicle: courier.vehicle } : null,
    };
  }
}

export default new TrackingService();
