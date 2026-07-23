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
  return new AIService(address, grpc.credentials.createInsecure());
}

export function createWorkflowServiceClient(address: string): any {
  const WorkflowService = loadService(
    'workflow_service.proto',
    'workflow_service',
    'WorkflowService',
  );
  return new WorkflowService(address, grpc.credentials.createInsecure());
}
