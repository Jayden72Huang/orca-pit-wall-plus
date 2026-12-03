const PROVIDERS = new Map([
  ['codex', 'OpenAI'],
  ['claude', 'Anthropic'],
  ['claude-agent-teams', 'Anthropic'],
  ['antigravity', 'Google'],
  ['grok', 'xAI']
])

export function providerName(agent: string | undefined): string {
  const provider = agent ? PROVIDERS.get(agent) : undefined
  return provider ? `<span class="provider-name">${provider}</span>` : ''
}
