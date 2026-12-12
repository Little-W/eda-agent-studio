export const DEFAULT_DFT_WORKFLOW_ID = "tpl-builtin-dft-7stage-flow";
export const DEFAULT_UVM_WAVEFORM_WORKFLOW_ID = "tpl-builtin-uvm-waveform-debug-flow";
export const DEFAULT_CDV_VCS_WORKFLOW_ID = "tpl-builtin-cdv-vcs-witness-flow";

const builtins = new Set([
  DEFAULT_DFT_WORKFLOW_ID,
  DEFAULT_UVM_WAVEFORM_WORKFLOW_ID,
  DEFAULT_CDV_VCS_WORKFLOW_ID,
]);

export function isBuiltinTemplate(id: string) {
  return builtins.has(id);
}
