import { trace } from '@opentelemetry/api';
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node';
import { BatchSpanProcessor } from '@opentelemetry/sdk-trace-base';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
const endpoint = process.env.PILOT_OTLP_ENDPOINT;
export const tracing = new NodeTracerProvider({ spanProcessors: endpoint ? [new BatchSpanProcessor(new OTLPTraceExporter({ url: endpoint }))] : [] });
tracing.register();
export const tracer = trace.getTracer('zoikopay-pilot-api', '0.1.0');
