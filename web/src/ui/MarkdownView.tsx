import Markdown from 'react-markdown'
import styles from './MarkdownView.module.css'

/** Markdown as text: react-markdown renders no raw HTML, so nothing written in
 *  a lore entry (or pasted into one) can inject markup. */
export function MarkdownView({ text }: { text: string }) {
  return (
    <div className={styles.markdown}>
      <Markdown>{text}</Markdown>
    </div>
  )
}
