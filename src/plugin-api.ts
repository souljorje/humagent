/** The public types for a plugin and the API passed to its hooks. */
export interface PluginApi {
  openComment(): void;
}

export interface Plugin {
  readonly id: string;
  readonly label: string;
  readonly icon: 'comment';
  onSelect(api: PluginApi): void;
}
