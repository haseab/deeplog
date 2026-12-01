/** Keep a failed deletion recoverable, even though its optimistic row is hidden. */
export async function commitEntryDeletion(options: {
  remove: () => void;
  restore: () => void;
  request: () => Promise<Response>;
  confirmed: () => void;
}) {
  options.remove();
  try {
    const response = await options.request();
    if (!response.ok) throw new Error(`Could not delete entry (${response.status}). The entry has been restored. Retry from its status button.`);
    options.confirmed();
  } catch (error) {
    options.restore();
    throw error;
  }
}
