import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { PrivacyPage } from '@/pages/LegalPages';

// The words between the tags.
const words = renderToStaticMarkup(<MemoryRouter><PrivacyPage /></MemoryRouter>).match(/>[^<>]+/g) ?? [];
const text = words.map((part) => part.slice(1)).join('').replace(/\s+/g, ' ');

describe('the privacy policy says what the app does', () => {
  it('names the company behind the AI assistant, and when it is used', () => {
    expect(text).toMatch(/Anthropic.*only if.*assistant/);
  });

  it('says request files are deleted after a while, not kept until the owner deletes them', () => {
    expect(text).toMatch(/files.*90 days after the request is finished or rejected/);
    expect(text).not.toMatch(/Requester details and files stay in the workspace until/);
  });

  it('says an invited address is kept, and for how long', () => {
    expect(text).toMatch(/email address a workspace owner invites.*after 30 days/);
  });
});
