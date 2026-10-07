import {
  Injectable,
  Logger,
  OnModuleInit,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Client, Connection, WorkflowStartOptions } from '@temporalio/client';
import {
  EmailNotificationPayload,
  AuditLogPayload,
  QueuedTask,
} from './interfaces';
import { runDetached } from '../common/async-utils';

const DEFAULT_TEMPORAL_ADDRESS = 'temporal:7233';
const TASK_QUEUE = 'background-tasks';
const MAX_RETRY_COUNT = 10;
const RETRY_INTERVAL_MS = 5_000;

@Injectable()
export class TemporalClientService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TemporalClientService.name);
  private client: Client | null = null;
  private connection: Connection | null = null;
  private connected = false;

  private readonly localQueue: QueuedTask[] = [];
  private retryTimer: ReturnType<typeof setInterval> | null = null;
  private readonly temporalAddress: string;

  constructor(private readonly configService: ConfigService) {
    this.temporalAddress =
      this.configService.get<string>('TEMPORAL_ADDRESS') ??
      DEFAULT_TEMPORAL_ADDRESS;
  }

  async onModuleInit(): Promise<void> {
    await this.connect();
    this.startRetryLoop();
  }

  async onModuleDestroy(): Promise<void> {
    this.stopRetryLoop();
    await this.disconnect();
  }

  /**
   * Triggers an email notification as a Temporal workflow.
   */
  async triggerEmailNotification(
    payload: EmailNotificationPayload,
  ): Promise<string> {
    const workflowId = `email-notification-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    return this.triggerBackgroundTask(
      'EmailNotificationWorkflow',
      payload as unknown as Record<string, unknown>,
      workflowId,
    );
  }

  /**
   * Triggers an audit log entry as a Temporal workflow.
   */
  async triggerAuditLog(payload: AuditLogPayload): Promise<string> {
    const workflowId = `audit-log-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    return this.triggerBackgroundTask(
      'AuditLogWorkflow',
      payload as unknown as Record<string, unknown>,
      workflowId,
    );
  }

  /**
   * Generic method to start any Temporal workflow for background tasks.
   * If Temporal is unavailable, the task is queued locally and retried on a timer.
   */
  async triggerBackgroundTask(
    workflowName: string,
    payload: Record<string, unknown>,
    workflowId?: string,
  ): Promise<string> {
    const id =
      workflowId ??
      `${workflowName}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;

    if (this.connected && this.client) {
      try {
        await this.startWorkflow(workflowName, id, payload);
        return id;
      } catch (error) {
        this.logger.warn(
          `Failed to start workflow "${workflowName}" (id: ${id}), queuing locally: ${(error as Error).message}`,
        );
        this.enqueueTask(workflowName, id, payload);
        this.connected = false;
        return id;
      }
    }

    this.logger.warn(
      `Temporal unavailable. Queuing task "${workflowName}" (id: ${id}) for retry.`,
    );
    this.enqueueTask(workflowName, id, payload);
    return id;
  }

  /**
   * Returns the number of tasks currently in the local queue.
   */
  getQueueSize(): number {
    return this.localQueue.length;
  }

  /**
   * Returns whether the Temporal client is currently connected.
   */
  isConnected(): boolean {
    return this.connected;
  }

  private async connect(): Promise<void> {
    try {
      this.connection = await Connection.connect({
        address: this.temporalAddress,
      });
      this.client = new Client({ connection: this.connection });
      this.connected = true;
      this.logger.log(
        `Connected to Temporal server at ${this.temporalAddress}`,
      );
    } catch (error) {
      this.logger.warn(
        `Failed to connect to Temporal at ${this.temporalAddress}: ${(error as Error).message}. Will retry in background.`,
      );
      this.connected = false;
    }
  }

  private async disconnect(): Promise<void> {
    try {
      if (this.connection) {
        await this.connection.close();
      }
    } catch {
      // Ignore errors during shutdown
    }
    this.client = null;
    this.connection = null;
    this.connected = false;
  }

  private async startWorkflow(
    workflowName: string,
    workflowId: string,
    payload: Record<string, unknown>,
  ): Promise<void> {
    if (!this.client) {
      throw new Error('Temporal client is not initialized');
    }

    const options: WorkflowStartOptions = {
      taskQueue: TASK_QUEUE,
      workflowId,
      args: [payload],
    };

    await this.client.workflow.start(workflowName, options);
    this.logger.debug(
      `Started workflow "${workflowName}" with id "${workflowId}"`,
    );
  }

  private enqueueTask(
    workflowName: string,
    workflowId: string,
    payload: Record<string, unknown>,
  ): void {
    this.localQueue.push({
      workflowName,
      workflowId,
      payload,
      queuedAt: Date.now(),
      retryCount: 0,
    });
  }

  private startRetryLoop(): void {
    this.retryTimer = setInterval(
      () =>
        runDetached(this.logger, 'Temporal retry queue', () =>
          this.processQueue(),
        ),
      RETRY_INTERVAL_MS,
    );
  }

  private stopRetryLoop(): void {
    if (this.retryTimer) {
      clearInterval(this.retryTimer);
      this.retryTimer = null;
    }
  }

  private async processQueue(): Promise<void> {
    if (this.localQueue.length === 0) {
      return;
    }

    // Try to reconnect if not connected
    if (!this.connected) {
      await this.connect();
      if (!this.connected) {
        return;
      }
    }

    const tasksToProcess = [...this.localQueue];
    this.localQueue.length = 0;

    for (const task of tasksToProcess) {
      try {
        await this.startWorkflow(
          task.workflowName,
          task.workflowId,
          task.payload,
        );
        this.logger.log(
          `Successfully retried queued workflow "${task.workflowName}" (id: ${task.workflowId})`,
        );
      } catch (error) {
        task.retryCount += 1;
        if (task.retryCount < MAX_RETRY_COUNT) {
          this.localQueue.push(task);
          this.logger.warn(
            `Retry ${task.retryCount}/${MAX_RETRY_COUNT} failed for "${task.workflowName}" (id: ${task.workflowId}): ${(error as Error).message}`,
          );
        } else {
          this.logger.error(
            `Dropping task "${task.workflowName}" (id: ${task.workflowId}) after ${MAX_RETRY_COUNT} retries.`,
          );
        }
        // Mark connection as unavailable on error
        this.connected = false;
        // Put remaining unprocessed tasks back into queue
        const remaining = tasksToProcess.slice(
          tasksToProcess.indexOf(task) + 1,
        );
        this.localQueue.push(...remaining);
        break;
      }
    }
  }
}
