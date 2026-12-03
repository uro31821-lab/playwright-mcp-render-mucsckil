import {Server} from '@modelcontextprotocol/sdk/server/index.js';
import {StreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {CallToolRequestSchema, ListToolsRequestSchema, ErrorCode, McpError} from '@modelcontextprotocol/sdk/types.js';

import {forecast, forecastTool} from './revenue-tool.mjs';

const STATUS_TOOL = 'jh_gemini_media_status';

async function readPublicStatus(readStatus) {
  try {
    const status = await readStatus();
    const analysis = status?.features?.analysis?.enabled;
    const generation = status?.features?.generation?.enabled;
    if (status?.ok === true && typeof analysis === 'boolean' && typeof generation === 'boolean' &&
        status.hardBillingCapGuaranteed === false) {
      return {ok: true, features: {analysis: {enabled: analysis}, generation: {enabled: generation}},
        hardBillingCapGuaranteed: false};
    }
  } catch { /* Do not expose local configuration, paths, or provider messages. */ }
  throw new McpError(ErrorCode.InternalError, 'Station status is unavailable.');
}

export async function handleStatusMcp(req, res, readStatus, report) {
  const server = new Server({name: 'jh-station-readonly', version: '1.0.0'}, {capabilities: {tools: {}}});
  server.setRequestHandler(ListToolsRequestSchema, () => {
    report?.('toolsListed');
    return {tools: [{
      name: STATUS_TOOL, description: 'Read Gemini feature status on this station.',
      annotations: {readOnlyHint: true, openWorldHint: false},
      inputSchema: {type: 'object', properties: {}, additionalProperties: false}
    }]};
  });
  server.setRequestHandler(CallToolRequestSchema, async ({params}) => {
    if (params.name !== STATUS_TOOL || Object.keys(params.arguments ?? {}).length !== 0) {
      throw new McpError(ErrorCode.InvalidParams, 'Expected the station status tool with empty arguments.');
    }
    const result = await readPublicStatus(readStatus);
    report?.('statusRead');
    return {content: [{type: 'text', text: JSON.stringify(result)}]};
  });
  return serve(server, req, res);
}

export async function handleRevenueMcp(req, res, report) {
  const server = new Server({name: 'jh-revenue-assistant', version: '1.0.0'}, {capabilities: {tools: {}}});
  server.setRequestHandler(ListToolsRequestSchema, () => {
    report?.('revenueToolsListed');
    return {tools: [forecastTool]};
  });
  server.setRequestHandler(CallToolRequestSchema, ({params}) => {
    if (params.name !== forecastTool.name) throw new McpError(ErrorCode.InvalidParams, 'Unknown revenue assistant action.');
    let result;
    try { result = forecast(params.arguments); }
    catch (error) {
      if (error instanceof RangeError) throw new McpError(ErrorCode.InvalidParams, error.message);
      throw error;
    }
    report?.('revenueForecastComputed');
    return {content: [{type: 'text', text: JSON.stringify(result)}]};
  });
  return serve(server, req, res);
}

async function serve(server, req, res) {
  const transport = new StreamableHTTPServerTransport({sessionIdGenerator: undefined, enableJsonResponse: true});
  res.once('close', () => { void server.close().catch(() => {}); });
  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
}
