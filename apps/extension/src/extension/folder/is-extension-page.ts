/** Whether this is the extension's own page rather than the on-page bubble. A website
 *  can read the bubble's DOM, so names from the user's disk must not appear there. */
export const isExtensionPage = (): boolean => location.protocol.endsWith('-extension:');
