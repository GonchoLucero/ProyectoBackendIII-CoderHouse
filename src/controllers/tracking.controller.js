import trackingService from '../services/tracking.service.js';
import { sendSuccess } from '../utils/response.utils.js';
import { HTTP_STATUS } from '../constants/index.js';

const getByCode = async (req, res) => {
  const tracking = await trackingService.getTracking(req.params.trackingCode);
  sendSuccess(res, HTTP_STATUS.OK, { payload: tracking });
};

export default { getByCode };
