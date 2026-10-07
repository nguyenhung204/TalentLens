/**
 * Dynamic proto-loader based gRPC clients for AI Service and Workflow Service.
 * Uses @grpc/proto-loader for proper protobuf binary serialization
 * (compatible with Python and Go gRPC servers).
 */
import * as grpc from '@grpc/grpc-js';
import * as protoLoader from '@grpc/proto-loader';
import * as fs from 'fs';
import * as path from 'path';

// The proto lives at <repo-root>/proto. __dirname differs between the
// compiled dist layout (5 levels deep) and ts-jest running from src
// (3 levels deep), so probe both.
const PROTO_DIR_CANDIDATES = [
  path.resolve(__dirname, '../../../../../proto'),
  path.resolve(__dirname, '../../../proto'),
];
const PROTO_DIR =
  PROTO_DIR_CANDIDATES.find((p) => fs.existsSync(p)) ?? PROTO_DIR_CANDIDATES[0];

const LOADER_OPTS: protoLoader.Options = {
  keepCase: false,
  longs: String,
  enums: String,
  defaults: true,
  oneofs: true,
};

function envInt(name: string, fallback: number): number {
  const parsed = Number(process.env[name]);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/**
 * HTTP/2 keepalive so a half-open connection (peer pod killed, NAT/conntrack
 * drop) is detected in ~keepalive_time + keepalive_timeout instead of hanging
 * an in-flight audio stream until its deadline.
 *
 * Defaults are deliberately compatible with servers that keep gRPC's default
 * ping enforcement (Go MinTime=5m, grpc-core min_recv_ping_interval 5m with
 * 2 strikes): pings are only sent while calls are active (servers reset ping
 * strikes whenever they send data), and the interval is 60s. Only enable
 * GRPC_KEEPALIVE_PERMIT_WITHOUT_CALLS / shorter intervals after the server's
 * keepalive enforcement policy is relaxed, otherwise it answers with
 * GOAWAY(too_many_pings) and drops every stream on the connection.
 */
function channelOptions(): grpc.ChannelOptions {
  return {
    'grpc.keepalive_time_ms': envInt('GRPC_KEEPALIVE_TIME_MS', 60_000),
    'grpc.keepalive_timeout_ms': envInt('GRPC_KEEPALIVE_TIMEOUT_MS', 10_000),
    'grpc.keepalive_permit_without_calls':
      process.env.GRPC_KEEPALIVE_PERMIT_WITHOUT_CALLS === 'true' ? 1 : 0,
  };
}

function loadService(
  protoFile: string,
  packageName: string,
  serviceName: string,
): any {
  const packageDefinition = protoLoader.loadSync(
    path.join(PROTO_DIR, protoFile),
    LOADER_OPTS,
  );
  const protoDescriptor = grpc.loadPackageDefinition(packageDefinition) as any;
  return protoDescriptor[packageName][serviceName];
}

export function createAIServiceClient(address: string): any {
  const AIService = loadService('ai_service.proto', 'ai_service', 'AIService');
  return new AIService(
    address,
    grpc.credentials.createInsecure(),
    channelOptions(),
  );
}

export function createWorkflowServiceClient(address: string): any {
  const WorkflowService = loadService(
    'workflow_service.proto',
    'workflow_service',
    'WorkflowService',
  );
  return new WorkflowService(
    address,
    grpc.credentials.createInsecure(),
    channelOptions(),
  );
}
