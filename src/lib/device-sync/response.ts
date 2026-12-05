/** Do not expose raw gateway/login pages or browser-specific JSON errors. */
export async function readTimerResponse(response: Response, operation: string): Promise<unknown> {
  try {
    const value:unknown=await response.json();
    if(!value||typeof value!=="object"||Array.isArray(value))throw Error("Invalid response shape");
    return value;
  }
  catch {
    throw new Error(`${operation} returned an unreadable response (HTTP ${response.status}). Your pending timer is still saved on this device.`);
  }
}
