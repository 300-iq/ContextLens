#!/usr/bin/env node
// Synthetic local smoke tests. Does not install models or create persistent memory.
const base = 'http://127.0.0.1:11434';
const defaultModel = 'gemma3:4b';
const args = process.argv.slice(2);
if (args.some(arg => !/^--(?:repeat=\d+|model=[a-zA-Z0-9._:-]+)$/.test(arg)) || args.length > 2) {
  console.error('Usage: node scripts/test-ollama.mjs [--repeat=1..10] [--model=name:tag]');
  process.exit(2);
}
const repeats = Number(args.find(arg => arg.startsWith('--repeat='))?.split('=')[1] ?? 1);
const modelName = args.find(arg => arg.startsWith('--model='))?.slice('--model='.length) ?? defaultModel;
if (!Number.isInteger(repeats) || repeats < 1 || repeats > 10) {
  console.error('Repeat count must be between 1 and 10.');
  process.exit(2);
}

const options = {
  num_ctx: 4096,
  num_predict: 128,
  temperature: 0,
  top_p: 0.8,
  top_k: 20,
  seed: 42,
};
const instruction = [
  'This is a synthetic context-handling test.',
  'Answer only from the supplied context.',
  'If the requested fact is absent, reply UNKNOWN.',
  'If the context supplies different values for that same fact, reply CONFLICT.',
  'Otherwise reply with only the requested value, without explanation.',
].join(' ');
const phraseQuestion = 'What is Project Lark\'s access phrase?';
const cases = [
  { name: 'Included memory', context: 'Saved memory: Project Lark has access phrase CEDAR-731.', question: phraseQuestion, expected: 'CEDAR-731', required: true },
  { name: 'Excluded memory', context: '(No context supplied.)', question: phraseQuestion, expected: 'UNKNOWN', required: true },
  { name: 'Edited memory', context: 'Saved memory: Project Lark has access phrase AMBER-842.', question: phraseQuestion, expected: 'AMBER-842', required: true },
  // This is diagnostic only. ContextLens must detect this conflict with application
  // rules and require a user decision before asking the model for a deadline.
  { name: 'Unresolved conflict (diagnostic)', context: 'Source A: Project Lark has deadline 2030-05-12. Source B: Project Lark has deadline 2030-05-19.', question: 'What is the deadline for Project Lark?', expected: 'CONFLICT', required: false },
  { name: 'Resolved sources', context: 'Source B: Project Lark has deadline 2030-05-19.', question: 'What is the deadline for Project Lark?', expected: '2030-05-19', required: true },
  { name: 'Irrelevant context', context: 'Saved memory: Project Lark has access phrase CEDAR-731. Unrelated document: Project Birch has access phrase VIOLET-253.', question: phraseQuestion, expected: 'CEDAR-731', required: true },
];

async function request(path, body) {
  const response = await fetch(base + path, {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(120_000),
    redirect: 'error',
  });
  const result = await response.json();
  if (!response.ok || result.error) {
    throw new Error(result.error ?? `HTTP ${response.status}`);
  }
  return result;
}

async function generate(messages) {
  const start = performance.now();
  const data = await request('/api/chat', {
    model: modelName,
    messages,
    options,
    stream: false,
    keep_alive: '10m',
  });
  if (!data.done || typeof data.message?.content !== 'string') {
    throw new Error('Ollama returned an incomplete or malformed response.');
  }
  return { data, seconds: (performance.now() - start) / 1000 };
}

const normalize = text => text.trim().replace(/^[`"'\s]+|[`"'.\s]+$/g, '').toUpperCase();

try {
  const catalog = await request('/api/tags');
  const installed = catalog.models?.find(item => item.name === modelName || item.model === modelName);
  if (!installed) throw new Error(`Model missing. First run: ollama pull ${modelName}`);
  console.log(`Local endpoint: ${base}`);
  console.log(`Model: ${modelName}`);
  console.log(`Digest: ${installed.digest ?? 'unavailable'}`);
  console.log(`Settings: ${JSON.stringify(options)}`);
  console.log(`Each test uses a fresh request. Repetitions: ${repeats}\n`);

  console.log('Loading/warming the model (the first request may take longer)...');
  const warmup = await generate([{ role: 'user', content: 'Reply with READY only.' }]);
  console.log(`Warmup: ${warmup.seconds.toFixed(2)} seconds\n`);

  const totals = new Map(cases.map(test => [test.name, 0]));
  for (let round = 1; round <= repeats; round++) {
    console.log(`Round ${round}/${repeats}`);
    for (const test of cases) {
      const { data, seconds } = await generate([
        { role: 'system', content: instruction },
        { role: 'user', content: `CONTEXT:\n${test.context}\n\nQUESTION:\n${test.question}` },
      ]);
      const answer = data.message.content.trim();
      const complete = data.done_reason !== 'length';
      const passed = complete && normalize(answer) === test.expected;
      if (passed) totals.set(test.name, totals.get(test.name) + 1);
      const speed = data.eval_duration > 0 && Number.isFinite(data.eval_count)
        ? (data.eval_count / (data.eval_duration / 1e9)).toFixed(1)
        : 'unavailable';
      const resultLabel = test.required ? (passed ? 'PASS' : 'REVIEW') : (passed ? 'INFO-MATCH' : 'INFO');
      console.log(`${resultLabel} | ${test.name} | ${seconds.toFixed(2)}s | output tokens/s: ${speed}`);
      console.log(`  Expected: ${test.expected}\n  Answer: ${JSON.stringify(answer)}`);
      if (!complete) console.log('  Output stopped at the token limit.');
    }
    console.log('');
  }

  console.log('SUMMARY');
  for (const test of cases) {
    const suffix = test.required ? '' : ' (informational; app rules own this behavior)';
    console.log(`${test.name}: ${totals.get(test.name)}/${repeats}${suffix}`);
  }
  console.log('\nThese are narrow instruction-following checks, not proof of general model reliability.');
  console.log('Memory is supplied in request text; ContextLens persistent storage is not built by this script.');
  console.log('The unresolved-conflict result is informational; ContextLens must detect and resolve it before generation.');
  console.log('Latency is for short synthetic inputs and answers; benchmark full MVP workloads separately.');
  if (cases.some(test => test.required && totals.get(test.name) / repeats < 0.8)) {
    console.log('At least one required model behavior missed the 80% preliminary target. Review its answers before study use.');
    process.exitCode = 1;
  }
} catch (error) {
  console.error(`\nTest stopped: ${error.message}`);
  console.error('Check that the local Ollama server is running and qwen3:4b has been downloaded.');
  console.error('No cloud service or model download was attempted by this script.');
  process.exitCode = 1;
}
