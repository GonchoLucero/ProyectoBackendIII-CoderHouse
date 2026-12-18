import { Router } from 'express';
import trackingController from '../controllers/tracking.controller.js';

const router = Router();

router.get('/:trackingCode', trackingController.getByCode);

export default router;
