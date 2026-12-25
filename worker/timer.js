// Cloudflare starts the GitHub build on time; GitHub's own schedule is often late or skipped.
// Needs the secret GH_TOKEN: a fine-grained GitHub token for this repository only, Actions read and write.
// The site itself is static files; this code runs for the timer and for unknown paths.
const DISPATCH = 'https://api.github.com/repos/bschwaiger/alpenhour/actions/workflows/deploy.yml/dispatches';

export default {
  fetch() {
    return new Response('Not found', { status: 404 });
  },
  async scheduled(event, env) {
    // Throwing marks the timer run as failed in the Cloudflare dashboard: no silent skips.
    if (!env.GH_TOKEN) throw new Error('GH_TOKEN is not set: the site is not being refreshed by this timer');
    const res = await fetch(DISPATCH, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.GH_TOKEN}`, Accept: 'application/vnd.github+json',
        'User-Agent': 'alpenhour-timer', 'X-GitHub-Api-Version': '2022-11-28',
      },
      body: JSON.stringify({ ref: 'main' }),
    });
    if (!res.ok) throw new Error(`GitHub refused to start the build: ${res.status}`);
  },
};
