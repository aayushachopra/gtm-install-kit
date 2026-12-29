// The only file that talks to a model. It sends text and gets validated JSON back.
// Neither route gives the model a tool, a file or a credential.
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { z } from 'zod';

export class ModelError extends Error {}
export type Model = { label: string; ask<T>(system: string, input: unknown, schema: z.ZodType<T>): Promise<T> };

export function claudeApi(model: string, client?: Pick<Anthropic, 'beta'>): Model {
  return {
    label: `${model} (API)`,
    async ask(system, input, schema) {
      try {
        const response = await (client ?? new Anthropic()).beta.messages.parse({
          model, max_tokens: 16_000,
          // If a safety check declines the request, the API retries it on a fallback model.
          betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
          output_config: { effort: 'medium', format: betaZodOutputFormat(schema) },
          system, messages: [{ role: 'user', content: JSON.stringify(input) }],
        });
        // Any other stop reason means the answer may be cut short or off-schema.
        if (response.stop_reason !== 'end_turn') throw new ModelError(`Claude stopped early (${response.stop_reason})`);
        return schema.parse(response.parsed_output);
      } catch (error) {
        if (error instanceof ModelError) throw error;
        throw new ModelError(`Claude gave no usable answer: ${error instanceof Error ? error.message.slice(0, 200) : 'unknown error'}`);
      }
    },
  };
}

/** Uses an installed, signed-in Claude Code. No API key needed. */
export function claudeCode(model: string): Model {
  return {
    label: `${model} (Claude Code)`,
    async ask(system, input, schema) {
      // Claude Code rejects the $schema header that Zod adds.
      const { $schema: _header, ...shape } = z.toJSONSchema(schema);
      const args = ['-p', '--model', model, '--output-format', 'json', '--json-schema', JSON.stringify(shape),
        '--system-prompt', system, '--tools', '', '--strict-mcp-config', '--setting-sources', '', '--no-session-persistence'];
      // Keys for the CRMs, the webhook and the data provider are not passed on. Claude Code's own sign-in is left alone.
      const { HUBSPOT_SERVICE_KEY: _crm, GTM_WEBHOOK_SECRET: _hook, APOLLO_API_KEY: _data, SALESFORCE_DOMAIN: _sfDomain, SALESFORCE_CLIENT_ID: _sfId, SALESFORCE_CLIENT_SECRET: _sfSecret, ...env } = process.env;
      const out = await new Promise<string>((done, fail) => {
        const child = spawn('claude', args, { cwd: tmpdir(), env, stdio: ['pipe', 'pipe', 'ignore'], timeout: 180_000 });
        let text = '';
        child.stdout.on('data', (chunk) => { text += chunk; });
        child.on('error', () => fail(new ModelError('Claude Code is not installed. Install it, or use --writer api')));
        child.on('close', (code) => code === 0 ? done(text) : fail(new ModelError(`Claude Code stopped with code ${code}`)));
        child.stdin.on('error', () => {});
        child.stdin.end(JSON.stringify(input));
      });
      try {
        const reply = z.object({ is_error: z.literal(false), structured_output: z.unknown() }).parse(JSON.parse(out));
        return schema.parse(reply.structured_output);
      } catch { throw new ModelError('Claude Code gave no usable answer'); }
    },
  };
}
