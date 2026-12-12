export async function deleteDocuments<T>(
  documents: readonly T[],
  remove: (document: T) => Promise<void>,
) {
  const failed: { document: T; error: string }[] = [];
  for (const document of documents) {
    try {
      await remove(document);
    } catch (error) {
      failed.push({ document, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return failed;
}
