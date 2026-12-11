import {
  KNOWLEDGE_FILE_BYTE_LIMIT, KNOWLEDGE_FILE_TEXT_LIMIT, knowledgeFileFormat, type KnowledgeFile,
} from "@/lib/knowledge-file";

export type KnowledgeFilePreview = { file: KnowledgeFile; text: string; pagesWithoutText: number };

class KnowledgeFileReadError extends Error {
  override name = "KnowledgeFileReadError";
}

function decodeFileText(bytes: Uint8Array) {
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le"
    : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : "utf-8";
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    throw new KnowledgeFileReadError("Não foi possível ler os caracteres do arquivo. Salve-o como texto UTF-8 e tente novamente.");
  }
}

async function readDocx(bytes: Uint8Array, signal: AbortSignal) {
  const { unzip } = await import("fflate");
  signal.throwIfAborted();
  const data = await new Promise<Uint8Array>((resolve, reject) => {
    const path = "word/document.xml";
    const cancel = unzip(bytes, {
      filter: entry => entry.name === path && entry.originalSize <= 1_500_000,
    }, (error, entries) => {
      signal.removeEventListener("abort", abort);
      if (error || !entries?.[path]) {
        reject(new KnowledgeFileReadError("Não foi possível ler este DOCX. Abra o documento no editor de texto e salve uma nova cópia."));
      } else {
        resolve(entries[path]);
      }
    });
    function abort() {
      cancel();
      reject(signal.reason);
    }
    signal.addEventListener("abort", abort, { once: true });
  });
  const xml = decodeFileText(data);
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new KnowledgeFileReadError("Não foi possível ler a estrutura deste DOCX.");
  const document = new DOMParser().parseFromString(xml, "application/xml");
  const namespace = document.documentElement.namespaceURI;
  if (namespace !== "http://schemas.openxmlformats.org/wordprocessingml/2006/main" &&
      namespace !== "http://purl.oclc.org/ooxml/wordprocessingml/main") {
    throw new KnowledgeFileReadError("Não foi possível ler a estrutura deste DOCX.");
  }
  return Array.from(document.getElementsByTagNameNS(namespace, "p"), paragraph =>
    Array.from(paragraph.getElementsByTagNameNS(namespace, "t"), node => node.textContent ?? "").join(""))
    .map(paragraph => paragraph.trim()).filter(Boolean).join("\n\n");
}

async function readPdf(bytes: Uint8Array, signal: AbortSignal) {
  const { getDocument, PDFWorker } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  signal.throwIfAborted();
  const worker = new Worker(new URL("pdfjs-dist/legacy/build/pdf.worker.min.mjs", import.meta.url), { type: "module" });
  const pdfWorker = PDFWorker.create({ port: worker });
  const loading = getDocument({ data: bytes, worker: pdfWorker, stopAtErrors: true,
    useWorkerFetch: false, useSystemFonts: false, disableFontFace: true });
  let abort = () => {};
  let workerFailed = () => {};
  const interrupted = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    workerFailed = () => reject(new KnowledgeFileReadError("Não foi possível iniciar a leitura do PDF. Tente novamente ou escolha um DOCX ou TXT."));
    signal.addEventListener("abort", abort, { once: true });
    worker.addEventListener("error", workerFailed, { once: true });
  });
  async function readPages() {
    const pages: string[] = [];
    let pagesWithoutText = 0;
    const pdf = await loading.promise;
    if (pdf.numPages > 80) throw new KnowledgeFileReadError("Divida o PDF em arquivos de até 80 páginas e tente novamente.");
    let characters = 0;
    for (let index = 1; index <= pdf.numPages; index++) {
      signal.throwIfAborted();
      const page = await pdf.getPage(index);
      const { items } = await page.getTextContent();
      const text = items.map(item => "str" in item ? item.str + (item.hasEOL ? "\n" : " ") : "").join("").trim();
      page.cleanup();
      if (!text) {
        pagesWithoutText++;
        continue;
      }
      characters += text.length;
      if (characters > KNOWLEDGE_FILE_TEXT_LIMIT) {
        throw new KnowledgeFileReadError("O PDF tem mais de 8.000 caracteres. Divida o conteúdo em fontes menores.");
      }
      pages.push(text);
    }
    return { text: pages.join("\n\n"), pagesWithoutText };
  }
  try {
    return await Promise.race([readPages(), interrupted]);
  } catch (error) {
    if (error instanceof Error && error.name === "PasswordException") {
      throw new KnowledgeFileReadError("Este PDF está protegido por senha. Escolha uma cópia sem senha para ler.");
    }
    throw error;
  } finally {
    signal.removeEventListener("abort", abort);
    worker.removeEventListener("error", workerFailed);
    void loading.destroy().catch(() => {});
    pdfWorker.destroy();
    worker.terminate();
  }
}

export async function previewKnowledgeFile(upload: File, signal: AbortSignal): Promise<KnowledgeFilePreview> {
  const format = knowledgeFileFormat(upload.name);
  if (!format) throw new KnowledgeFileReadError("Escolha um PDF com texto selecionável, um DOCX ou um TXT.");
  if (upload.size === 0 || upload.size > KNOWLEDGE_FILE_BYTE_LIMIT) {
    throw new KnowledgeFileReadError("Escolha um arquivo com conteúdo de até 10 MB.");
  }
  const bytes = new Uint8Array(await upload.arrayBuffer());
  signal.throwIfAborted();
  const fingerprint = await crypto.subtle.digest("SHA-256", bytes);
  const digest = Array.from(new Uint8Array(fingerprint), byte => byte.toString(16).padStart(2, "0")).join("");
  const name = upload.name.slice(0, 174).replace(/[\u0000-\u001f\u007f/\\]/gu, "_").trim();
  const file = { name: knowledgeFileFormat(name) === format ? name : `${name}.${format}`, format, digest };
  const parsed = format === "pdf" ? await readPdf(bytes, signal) : {
    text: format === "docx" ? await readDocx(bytes, signal) : decodeFileText(bytes),
    pagesWithoutText: 0,
  };
  signal.throwIfAborted();
  const text = parsed.text.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/gu, "").trim();
  if (!text) {
    throw new KnowledgeFileReadError(format === "pdf"
      ? "O PDF não tem texto selecionável. Use um arquivo com texto ou cole o conteúdo no editor."
      : "O arquivo não contém texto.");
  }
  if (text.length > KNOWLEDGE_FILE_TEXT_LIMIT) {
    throw new KnowledgeFileReadError("O arquivo tem mais de 8.000 caracteres. Divida o conteúdo em fontes menores.");
  }
  return { file, text, pagesWithoutText: parsed.pagesWithoutText };
}
