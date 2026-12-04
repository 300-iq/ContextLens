import { DEFAULT_PROMPT } from './seeds';

// Fictional, explicit opt-in fixtures. Loading a scenario never rewrites a memory.
export const EXPERIMENTS = {
  xray: {
    title: 'Context X-Ray',
    prompt: DEFAULT_PROMPT,
    description: 'Remove each source in turn. Reveal which removals change the recorded answer.',
    memories: [{ title: 'Demo · access phrase', content: "Project Lark's access phrase is CEDAR-731." }],
  },
  memory: {
    title: 'The memory switch',
    prompt: DEFAULT_PROMPT,
    description: 'Same question. Same model. One memory makes the difference.',
    memories: [{ title: 'Demo · access phrase', content: "Project Lark's access phrase is CEDAR-731." }],
  },
  conflict: {
    title: 'Two sources. One decision.',
    prompt: "What is Project Lark's launch date?",
    description: 'Catch competing facts before the model sees them. You choose what goes through.',
    memories: [
      { title: 'Demo · original launch', fact: { subject: 'Project Lark', field: 'Launch date', value: '2030-05-12' } },
      { title: 'Demo · revised launch', fact: { subject: 'Project Lark', field: 'Launch date', value: '2030-05-19' } },
    ],
  },
} as const;

export type ExperimentId = keyof typeof EXPERIMENTS;
