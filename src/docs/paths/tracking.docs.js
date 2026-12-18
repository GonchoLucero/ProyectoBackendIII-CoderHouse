import { TrackingNotFoundError } from '../../errors/index.js';
import { ref, success, errors, sample } from '../helpers.js';
import { serverErrors } from './common.js';

const CODE = 'SN-A1B2C3D4E5';

export const trackingPaths = {
  '/api/tracking/{trackingCode}': {
    get: {
      tags: ['Tracking'],
      summary: 'Seguir un envío por su código',
      description:
        'Devuelve el estado del envío a partir del código de seguimiento de su entrega (sin distinguir mayúsculas). No expone datos personales del cliente ni la dirección completa.',
      parameters: [
        {
          name: 'trackingCode',
          in: 'path',
          required: true,
          description: 'Código de seguimiento de la entrega',
          schema: { type: 'string', example: CODE },
        },
      ],
      responses: {
        200: success('Estado del envío', {
          type: 'object',
          properties: { status: { type: 'string' }, payload: ref('TrackingInfo') },
        }),
        ...errors('GET', `/api/tracking/${CODE}`, { 404: [sample(new TrackingNotFoundError(CODE))], ...serverErrors }),
      },
    },
  },
};
