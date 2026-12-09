// Renders Markdown (replies, lore notes) as HTML, with app links going through the router.
import Markdown, { type Components } from 'react-markdown'
import { Link } from 'react-router'
import styles from './MarkdownView.module.css'

/** Links within the app (paths starting with one "/") go through the router, so
 *  following one doesn't reload the page. */
const components: Components = {
  a: ({ href, children }) =>
    href?.startsWith('/') && !href.startsWith('//') ? (
      <Link to={href}>{children}</Link>
    ) : (
      <a href={href}>{children}</a>
    ),
}

/** Markdown as text: react-markdown renders no raw HTML, so nothing written in
 *  a lore entry (or pasted into one) can inject markup. */
export function MarkdownView({ text }: { text: string }) {
  return (
    <div className={styles.markdown}>
      <Markdown components={components}>{text}</Markdown>
    </div>
  )
}
