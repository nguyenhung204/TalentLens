import type { TransactionManager } from '../database';

/** Client handed out by `TransactionManager.execute` (keeps `pg` out of services). */
export type TxClient = Parameters<
  Parameters<TransactionManager['execute']>[0]
>[0];
