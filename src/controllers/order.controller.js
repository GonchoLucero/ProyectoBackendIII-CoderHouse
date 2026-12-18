import orderService from '../services/order.service.js';
import { sendSuccess } from '../utils/response.utils.js';
import { HTTP_STATUS } from '../constants/index.js';
import uploadService from '../services/upload.service.js';

const getAll = async (req, res) => {
  const { limit, page, status, priority } = req.query;
  const result = await orderService.getOrders({ limit, page, status, priority });
  sendSuccess(res, HTTP_STATUS.OK, result);
};

const getById = async (req, res) => {
  const order = await orderService.getOrderById(req.params.oid);
  sendSuccess(res, HTTP_STATUS.OK, { payload: order });
};

const create = async (req, res) => {
  const result = await orderService.createOrder(req.body);
  sendSuccess(res, HTTP_STATUS.CREATED, { payload: result });
};

const update = async (req, res) => {
  const order = await orderService.updateOrder(req.params.oid, req.body);
  sendSuccess(res, HTTP_STATUS.OK, { payload: order });
};

const remove = async (req, res) => {
  await orderService.deleteOrder(req.params.oid);
  res.status(HTTP_STATUS.NO_CONTENT).send();
};

const updateStatus = async (req, res) => {
  const result = await orderService.updateOrderStatus(req.params.oid, req.body);
  sendSuccess(res, HTTP_STATUS.OK, { payload: result });
};

const uploadReceipt = async (req, res) => {
  const result = await uploadService.uploadOrderReceipt(req.params.oid, req.file, req.body);
  sendSuccess(res, HTTP_STATUS.CREATED, { payload: result });
};

export default { getAll, getById, create, update, remove, updateStatus, uploadReceipt };
