export type CrmContactImportIssue = {
  row: number;
  status: "skipped" | "error";
  message: string;
};

export type CrmContactImportSummary = {
  totalRows: number;
  created: number;
  updated: number;
  skipped: number;
  errors: number;
  whatsAppOptOutsRecorded: number;
};

export type CrmContactImportResult = {
  summary: CrmContactImportSummary;
  issues: CrmContactImportIssue[];
};
