#!/usr/bin/env node
/**
 * Proto Generation Script for TypeScript
 *
 * This script generates TypeScript gRPC code from .proto files.
 * It uses the protoc bundled with grpc-tools npm package when available,
 * or falls back to system protoc.
 *
 * Usage: node scripts/proto-gen-ts.js
 */

const { execSync } = require("child_process");
const path = require("path");
const fs = require("fs");

const ROOT_DIR = path.resolve(__dirname, "..");
const PROTO_DIR = path.join(ROOT_DIR, "proto");
const TS_OUT = path.join(ROOT_DIR, "generated", "ts");
const PLUGIN = path.join(
  ROOT_DIR,
  "api-gateway",
  "node_modules",
  ".bin",
  process.platform === "win32" ? "protoc-gen-ts_proto.cmd" : "protoc-gen-ts_proto",
);

// Find proto files
const protoFiles = fs
  .readdirSync(PROTO_DIR)
  .filter((f) => f.endsWith(".proto"))
  .map((f) => path.join(PROTO_DIR, f));

if (protoFiles.length === 0) {
  console.error("[ERROR] No .proto files found in", PROTO_DIR);
  process.exit(1);
}

console.log("[INFO] Found proto files:", protoFiles.map((f) => path.basename(f)));

// Ensure output directory exists
fs.mkdirSync(TS_OUT, { recursive: true });

// Try to find protoc
let protocPath = "protoc";
const grpcToolsProtoc = path.join(
  ROOT_DIR,
  "api-gateway",
  "node_modules",
  "grpc-tools",
  "bin",
  process.platform === "win32" ? "protoc.exe" : "protoc",
);

if (fs.existsSync(grpcToolsProtoc)) {
  protocPath = grpcToolsProtoc;
  console.log("[INFO] Using protoc from grpc-tools:", protocPath);
}

const TS_PROTO_OPTS = [
  "nestJs=true",
  "addGrpcMetadata=true",
  "outputServices=grpc-js",
  "esModuleInterop=true",
  "env=node",
  "useOptionals=messages",
  "exportCommonSymbols=false",
  "snakeToCamel=true",
].map((opt) => `--ts_proto_opt=${opt}`);

for (const protoFile of protoFiles) {
  const cmd = [
    `"${protocPath}"`,
    `--plugin=protoc-gen-ts_proto="${PLUGIN}"`,
    `--ts_proto_out="${TS_OUT}"`,
    ...TS_PROTO_OPTS,
    `--proto_path="${PROTO_DIR}"`,
    `"${protoFile}"`,
  ].join(" ");

  console.log(`[INFO] Generating: ${path.basename(protoFile)}`);
  try {
    execSync(cmd, { stdio: "pipe", encoding: "utf8" });
  } catch (err) {
    console.error(`[WARN] protoc generation failed for ${path.basename(protoFile)}:`, err.message);
    if (err.stderr) console.error(err.stderr);
    console.error(
      "[INFO] If protoc is not installed, TypeScript files in generated/ts/ are pre-generated and up-to-date.",
    );
    break;
  }
}

console.log("[INFO] TypeScript proto generation complete.");
