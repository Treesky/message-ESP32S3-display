export class ActionRouter {
  constructor({ macAppController, cliSessionRegistry }) {
    this.macAppController = macAppController;
    this.cliSessionRegistry = cliSessionRegistry;
  }

  async inspectCapabilities(approval) {
    if (approval.source.kind === "cli") {
      return this.cliSessionRegistry.getCapabilities(
        approval.source.instanceId,
      );
    }
    return this.macAppController.inspectCapabilities(approval);
  }

  async execute(action, approval) {
    if (approval.source.kind === "cli") {
      return this.cliSessionRegistry.execute(
        approval.source.instanceId,
        action,
        approval,
      );
    }
    return this.macAppController.execute(action, approval);
  }

  async checkAccessibility({ prompt = false } = {}) {
    return this.macAppController.checkAccessibility({ prompt });
  }
}
