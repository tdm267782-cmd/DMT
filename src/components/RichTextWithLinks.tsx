import { Fragment } from 'react';

interface RichTextWithLinksProps {
  text: string;
}

const URL_MATCH_REGEX = /(^|[\s(>\[])((?:https?:\/\/|www\.)[^\s<>"]+)/gi;
const TRAILING_PUNCT_REGEX = /[.,!?;:'")\]}]+$/;

function toSafeHttpUrl(rawUrl: string): string | null {
  const candidate = rawUrl.toLowerCase().startsWith('www.') ? `https://${rawUrl}` : rawUrl;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export function RichTextWithLinks({ text }: RichTextWithLinksProps) {
  if (!text) return null;

  const nodes: Array<{ type: 'text'; value: string } | { type: 'link'; display: string; href: string }> = [];
  let lastIndex = 0;

  for (const match of text.matchAll(URL_MATCH_REGEX)) {
    const fullMatch = match[0];
    const leadingSep = match[1] || '';
    const rawMatchedUrl = match[2] || '';
    const matchIndex = match.index ?? 0;
    const urlStart = matchIndex + leadingSep.length;

    if (urlStart > lastIndex) {
      nodes.push({ type: 'text', value: text.slice(lastIndex, urlStart) });
    }

    let cleanUrl = rawMatchedUrl;
    let trailing = '';
    const punctMatch = rawMatchedUrl.match(TRAILING_PUNCT_REGEX);
    if (punctMatch) {
      let stripCount = punctMatch[0].length;
      // Preserve balanced closing parentheses like https://en.wikipedia.org/wiki/Foo_(bar)
      if (punctMatch[0].includes(')')) {
        const openParens = (rawMatchedUrl.match(/\(/g) || []).length;
        const closeParens = (rawMatchedUrl.match(/\)/g) || []).length;
        if (openParens >= closeParens) {
          stripCount = 0;
        }
      }
      if (stripCount > 0) {
        cleanUrl = rawMatchedUrl.slice(0, rawMatchedUrl.length - stripCount);
        trailing = rawMatchedUrl.slice(rawMatchedUrl.length - stripCount);
      }
    }

    const safeHref = toSafeHttpUrl(cleanUrl);
    if (safeHref && cleanUrl.length > 0) {
      nodes.push({ type: 'link', display: cleanUrl, href: safeHref });
      if (trailing) {
        nodes.push({ type: 'text', value: trailing });
      }
    } else {
      nodes.push({ type: 'text', value: fullMatch.slice(leadingSep.length) });
    }

    lastIndex = matchIndex + fullMatch.length;
  }

  if (lastIndex < text.length) {
    nodes.push({ type: 'text', value: text.slice(lastIndex) });
  }

  return (
    <>
      {nodes.map((node, idx) =>
        node.type === 'link' ? (
          <a
            key={`${idx}-${node.href}`}
            href={node.href}
            target="_blank"
            rel="noopener noreferrer nofollow ugc"
            onClick={(e) => e.stopPropagation()}
            className="text-blue-600 dark:text-blue-400 hover:text-blue-500 dark:hover:text-blue-300 underline decoration-blue-500/50 underline-offset-2 break-all transition-colors"
          >
            {node.display}
          </a>
        ) : (
          <Fragment key={idx}>{node.value}</Fragment>
        )
      )}
    </>
  );
}
