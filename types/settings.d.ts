export type FileLevel = 'local' | 'project' | 'system';
export type Probe = 'project' | 'repo-owner' | 'repo-name';
export interface Entry {
  /** the name a reader asks for */
  key: string;
  /** the name in the environment and in the files */
  variable: string;
  /** the file levels it may come from (the environment always may) */
  levels: readonly FileLevel[];
  valid: RegExp | ((value: string) => boolean);
  /** what the error says of a refused value ("is not valid") */
  invalid?: string;
  /** what it is, in words */
  what: string;
  /** the files that read it */
  readers: readonly string[];
  /** a lookup when no level has it */
  probe?: Probe;
  /** its value is never printed */
  secret?: boolean;
  /** measured from the project's own runs, not chosen */
  calibration?: boolean;
  /** optional; unset is the old path, and RT_PRODUCT_FACTS=off makes it null */
  productFact?: boolean;
  /** the system's own deployment keeps it in its processes' environment, which dispatch.sh --install writes into its schedule (#2127) */
  processOnly?: boolean;
  /** a CLI reads it from the environment alone; no tool reads it from a file */
  fromEnvironment?: boolean;
  /** only rational-trains.env, never ~/.config/rt-train/ (every deployment reads those) */
  checkoutOnly?: boolean;
  /**
   * whose it is (#2158): team, it changes how a train or a review behaves, or it is a fact of the deployment every operator
   * shares, so the product file may set it and a local or environment value over that one is said; machine, a secret, a path,
   * a login, this machine's capacity or a personal override
   */
  scope: 'team' | 'machine';
  /** a team's key no machine overrides (#2193): its product file or the system's defaults set it; the environment's value is refused */
  noOverride?: boolean;
  /** its old name, still read as it with a notice; both set to different values are refused (#560) */
  was?: string;
}
