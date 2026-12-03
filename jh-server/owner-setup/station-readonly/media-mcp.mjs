import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {StreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {z} from 'zod';
import {registerGeminiMediaTools} from '../gemini-media/gemini-tools.mjs';

const textResult = value => ({content: [{type: 'text', text: JSON.stringify(value)}]});

export function createMediaMcpHandler(service, env = process.env) {
  return async function handleMedia(req, res, report) {
    const server = new McpServer({name: 'JH Media Assistants', version: '1.0.0'}, {
      instructions: '영비서는 공개 YouTube의 지정 구간을 분석하고 편비서는 텍스트나 사진으로 짧은 영상을 만듭니다. 먼저 무료 견적을 보여주세요. 사용자가 해당 견적으로 실행을 요청한 뒤에만 비용이 드는 제출을 진행하세요.'
    });
    registerGeminiMediaTools({env, z, textResult, getService: () => service,
      registerOAuthTool(name, config, invoke) {
        server.registerTool(name, config, async (args, extra) => {
          const reply = await invoke(args, extra);
          report?.(name);
          return reply;
        });
      }
    });
    const transport = new StreamableHTTPServerTransport({sessionIdGenerator: undefined, enableJsonResponse: true});
    res.once('close', () => { void server.close().catch(() => {}); });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  };
}
