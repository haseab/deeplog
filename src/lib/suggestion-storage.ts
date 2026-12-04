/** Suggestions belong to the connected account, never to the session credential. */
export function suggestionStorageKey(key: string): string {
  const account = localStorage.getItem("deeplog_recent_active_account");
  return account ? `${key}:${account}` : key;
}

export function claimLegacySuggestionCaches(account: string) {
  if (localStorage.getItem("deeplog_description_scoped_v1")) return;
  const owner = localStorage.getItem("deeplog_recent_active_account") || account;
  for (const key of ["deeplog_description_history_v1", ...["activities", "items", "contexts"].flatMap(section =>
    [`deeplog_description_${section}`, `deeplog_description_${section}_removed`])]) {
    const value = localStorage.getItem(key);
    if (value && !localStorage.getItem(`${key}:${owner}`)) localStorage.setItem(`${key}:${owner}`, value);
  }
  localStorage.setItem("deeplog_description_scoped_v1", "1");
}
