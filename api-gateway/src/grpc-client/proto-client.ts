/**
 * Dynamic proto-loader based gRPC client for AI Service.
 * Uses @grpc/proto-loader for proper protobuf binary serialization
 * (compatible with Python gRPC server).
 */
import * as grpc from '@grpc/grpc-js';
import * as protoLoader from '@grpc/proto-loader';
import * as path from 'path';

const AI_PROTO_PATH = path.resolve(__dirname, '../../../../../proto/ai_service.proto');

const packageDefinition = protoLoader.loadSync(AI_PROTO_PATH, {
  keepCase: false,
  longs: String,
  enums: String,
  defaults: true,
  oneofs: true,
});

const protoDescriptor = grpc.loadPackageDefinition(packageDefinition) as any;
const aiServiceProto = protoDescriptor.ai_service;

export function createAIServiceClient(address: string): any {
  return new aiServiceProto.AIService(
    address,
    grpc.credentials.createInsecure(),
  );
}
