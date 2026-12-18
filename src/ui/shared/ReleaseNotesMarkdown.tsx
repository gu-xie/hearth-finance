import React from "react";

function renderInline(raw: string, keyPrefix: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const tokenRe = /`([^`]+)`|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|\*\*([^*]+)\*\*|\*([^*]+)\*/g;
  let last = 0;
  let idx = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRe.exec(raw)) !== null) {
    if (match.index > last) {
      nodes.push(raw.slice(last, match.index));
    }
    const key = `${keyPrefix}-${idx++}`;
    if (match[1] !== undefined) {
      nodes.push(
        <code
          key={key}
          style={{
            fontSize: "0.92em",
            padding: "1px 4px",
            borderRadius: 4,
            background: "var(--surface-2, rgba(128,128,128,0.14))",
          }}
        >
          {match[1]}
        </code>,
      );
    } else if (match[2] !== undefined && match[3] !== undefined) {
      nodes.push(
        <a key={key} href={match[3]} target="_blank" rel="noreferrer" style={{ textDecoration: "underline" }}>
          {match[2]}
        </a>,
      );
    } else if (match[4] !== undefined) {
      nodes.push(<strong key={key}>{match[4]}</strong>);
    } else if (match[5] !== undefined) {
      nodes.push(<em key={key}>{match[5]}</em>);
    }
    last = tokenRe.lastIndex;
  }

  if (last < raw.length) {
    nodes.push(raw.slice(last));
  }
  return nodes;
}

/**
 * Lightweight, XSS-safe Markdown renderer for GitHub release notes.
 * Renders headings, bullet lists, fenced code blocks, horizontal rules,
 * inline code, bold/italic, and safe https:// links using React elements only.
 */
export const ReleaseNotesMarkdown: React.FC<{ notes: string }> = ({ notes }) => {
  const lines = notes.replace(/\r\n/g, "\n").split("\n");
  const blocks: React.ReactNode[] = [];
  let listItems: string[] = [];
  let inCode = false;
  let codeLines: string[] = [];
  let keyIdx = 0;

  const flushList = () => {
    if (listItems.length === 0) return;
    const items = listItems;
    listItems = [];
    const listKey = `ul-${keyIdx++}`;
    blocks.push(
      <ul key={listKey} style={{ margin: "4px 0 8px", paddingLeft: 18 }}>
        {items.map((item, i) => (
          <li key={`${listKey}-${i}`} style={{ margin: "2px 0" }}>
            {renderInline(item, `${listKey}-${i}`)}
          </li>
        ))}
      </ul>,
    );
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith("```")) {
      flushList();
      if (inCode) {
        blocks.push(
          <pre
            key={`pre-${keyIdx++}`}
            style={{
              margin: "6px 0",
              padding: "8px 10px",
              borderRadius: 6,
              background: "var(--surface-2, rgba(128,128,128,0.12))",
              overflowX: "auto",
              fontSize: 11.5,
              lineHeight: 1.45,
            }}
          >
            <code>{codeLines.join("\n")}</code>
          </pre>,
        );
        codeLines = [];
        inCode = false;
      } else {
        inCode = true;
      }
      continue;
    }

    if (inCode) {
      codeLines.push(line);
      continue;
    }

    if (!trimmed) {
      flushList();
      continue;
    }

    if (/^---+$/.test(trimmed) || /^\*\*\*+$/.test(trimmed)) {
      flushList();
      blocks.push(
        <hr
          key={`hr-${keyIdx++}`}
          style={{ border: 0, borderTop: "1px solid var(--border-subtle, rgba(128,128,128,0.2))", margin: "10px 0" }}
        />,
      );
      continue;
    }

    const heading = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (heading) {
      flushList();
      const k = `h-${keyIdx++}`;
      blocks.push(
        <div
          key={k}
          style={{
            fontWeight: 600,
            fontSize: 12.5,
            color: "var(--text-primary)",
            margin: blocks.length === 0 ? "0 0 4px" : "10px 0 4px",
          }}
        >
          {renderInline(heading[2], k)}
        </div>,
      );
      continue;
    }

    const li = trimmed.match(/^[-*]\s+(.+)$/);
    if (li) {
      listItems.push(li[1]);
      continue;
    }

    flushList();
    const k = `p-${keyIdx++}`;
    blocks.push(
      <p key={k} style={{ margin: "0 0 6px" }}>
        {renderInline(trimmed, k)}
      </p>,
    );
  }

  if (inCode && codeLines.length > 0) {
    blocks.push(
      <pre
        key={`pre-${keyIdx++}`}
        style={{
          margin: "6px 0",
          padding: "8px 10px",
          borderRadius: 6,
          background: "var(--surface-2, rgba(128,128,128,0.12))",
          overflowX: "auto",
          fontSize: 11.5,
          lineHeight: 1.45,
        }}
      >
        <code>{codeLines.join("\n")}</code>
      </pre>,
    );
  }
  flushList();

  return (
    <div
      data-testid="release-notes-markdown"
      style={{
        marginTop: 8,
        fontSize: 12,
        lineHeight: 1.55,
        color: "var(--text-secondary)",
      }}
    >
      {blocks}
    </div>
  );
};
