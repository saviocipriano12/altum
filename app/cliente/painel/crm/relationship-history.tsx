import { toCrmDate } from "@/app/cliente/painel/components/crm-workspace";
import styles from "./customers.module.css";

type HistoryEvent = {
  id: string;
  title?: string;
  detail?: string;
  type?: string;
  createdAt?: unknown;
};

type HistoryNote = {
  id: string;
  text?: string;
  authorName?: string;
  createdAt?: unknown;
};

export function RelationshipHistory({ events, notes }: { events: HistoryEvent[]; notes: HistoryNote[] }) {
  const noteEntries = notes.map(note => ({
    id: `note:${note.id}`,
    title: note.authorName ? `Nota de ${note.authorName}` : "Nota interna",
    detail: note.text,
    date: toCrmDate(note.createdAt),
  }));
  const eventEntries = events.flatMap(event => {
    const date = toCrmDate(event.createdAt);
    const duplicateNote = event.type === "note_added" && date && noteEntries.some(note =>
      note.date && Math.abs(note.date.getTime() - date.getTime()) < 2000 && note.detail?.slice(0, 240) === event.detail
    );
    return duplicateNote ? [] : [{ id: `event:${event.id}`, title: event.title || "Atividade registrada", detail: event.detail, date }];
  });
  const entries = [...noteEntries, ...eventEntries].sort((first, second) => (second.date?.getTime() ?? 0) - (first.date?.getTime() ?? 0));
  const entriesByDay = new Map<string, typeof entries>();
  for (const entry of entries) {
    const day = entry.date?.toLocaleDateString("pt-BR", { day: "numeric", month: "long", year: "numeric" }) || "Sem data registrada";
    const dayEntries = entriesByDay.get(day);
    if (dayEntries) dayEntries.push(entry);
    else entriesByDay.set(day, [entry]);
  }

  if (!entriesByDay.size) return <p className={styles.profileMuted}>Ainda não há notas ou atividades registradas.</p>;

  return [...entriesByDay].map(([day, entries]) => (
    <section key={day}>
      <h4 className={styles.historyDate}>{day}</h4>
      <ul className={styles.historyList}>
        {entries.map(entry => (
          <li key={entry.id}>
            <div className={styles.historyEntryTitle}>
              <strong>{entry.title}</strong>
              {entry.date ? <time dateTime={entry.date.toISOString()}>{entry.date.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}</time> : null}
            </div>
            {entry.detail ? <p>{entry.detail}</p> : null}
          </li>
        ))}
      </ul>
    </section>
  ));
}
