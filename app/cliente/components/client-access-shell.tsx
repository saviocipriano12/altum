import Link from "next/link";
import { ShieldCheck } from "lucide-react";
import type { ReactNode } from "react";
import { ClienteHelp } from "./cliente-help";
import styles from "./client-access.module.css";

export function ClientAccessShell({ title, description, children, footer }: {
  title: string;
  description?: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <main className={styles.shell} data-altum-surface="auth">
      <header className={styles.toolbar}>
        <Link href="/" className={styles.brand}><ShieldCheck size={21} aria-hidden="true" /> Cyprian</Link>
        <ClienteHelp />
      </header>
      <div className={styles.content}>
        <section className={styles.surface} aria-labelledby="client-access-title">
          <header>
            <h1 id="client-access-title">{title}</h1>
            {description && <p className={styles.description}>{description}</p>}
          </header>
          {children}
        </section>
        {footer && <footer className={styles.footer}>{footer}</footer>}
      </div>
    </main>
  );
}
