import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import styles from "./assistant-answer.module.css";

export function AssistantAnswer({ text }: { text: string }) {
  return <div className={styles.answer}>
    <Markdown remarkPlugins={[remarkGfm]} skipHtml components={{
      h1: ({ children }) => <h3>{children}</h3>,
      h2: ({ children }) => <h3>{children}</h3>,
      h3: ({ children }) => <h4>{children}</h4>,
      table: ({ children }) => <div className={styles.table} tabIndex={0} role="region" aria-label="Tabela da resposta"><table>{children}</table></div>,
      img: ({ alt }) => <span>{alt}</span>,
      a: ({ href, children }) => href ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a> : <span>{children}</span>,
    }}>{text}</Markdown>
  </div>;
}
