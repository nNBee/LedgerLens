import type { ImportFileError } from "@ledgerlens/contracts";
import { fileErrorMessages } from "./fileErrors";
import styles from "./FileError.module.css";

export function FileError({ error, className }: { error: ImportFileError; className?: string }) {
  const messages = fileErrorMessages(error);
  return <div className={`${styles.error} ${className ?? ""}`}><p>{messages.summary}</p>
    {messages.details.length > 0 && <ul className={styles.details}>{messages.details.map(message => <li key={message}>{message}</li>)}</ul>}
  </div>;
}
