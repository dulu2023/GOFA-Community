/** Historical community table, Trade_Center revision 34842 (2015-02-19).
 * Values are units sold per 100 received. Not a storage capacity table.
 */
export const resourceTradeRules = {
  ruleVersion: 'trade-ratio-2',
  soldPerHundredByLevel: [350,340,330,320,310,300,290,280,270,260,255,250,245,240,235,230,225,220,215,210],
  evidence: 'https://galaxyonfire.wiki.gg/index.php?title=Trade_Center&oldid=34842',
  // Unconfirmed original semantics: retain these existing playtest policies.
  multipleCenters: 'sum-levels-capped-at-20',
  bargaining: 'existing-commander-multiplier'
} as const;
