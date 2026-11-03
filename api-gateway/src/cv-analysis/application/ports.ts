import type { CvRepository } from '../../database';
import type {
  CvAnalysisProgressPayload,
  HrEventsGateway,
} from '../../realtime/hr-events.gateway';

/** Read port for CV ownership checks (implemented by CvRepository). */
export type CvOwnerLookup = Pick<CvRepository, 'getOwner'>;

/** Websocket progress port (implemented by HrEventsGateway). */
export type CvAnalysisProgressEmitter = Pick<
  HrEventsGateway,
  'emitCvAnalysisProgress'
>;

export type { CvAnalysisProgressPayload };
