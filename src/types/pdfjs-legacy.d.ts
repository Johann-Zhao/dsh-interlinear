declare module 'pdfjs-dist/legacy/build/pdf.mjs' {
  export function getDocument(params: Record<string, unknown>): {
    promise: Promise<unknown>
    destroy?: () => Promise<void>
  }
}
