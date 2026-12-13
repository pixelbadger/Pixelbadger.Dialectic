export class GameNotFoundError extends Error {
  constructor(id: string) {
    super(`game "${id}" not found`);
    this.name = "GameNotFoundError";
  }
}

export class IncompatibleGameError extends Error {
  constructor(id: string, detail: string) {
    super(`game "${id}" is incompatible: ${detail}`);
    this.name = "IncompatibleGameError";
  }
}

export class TemplateNotFoundError extends Error {
  constructor(id: string) {
    super(`template "${id}" not found (no build for it)`);
    this.name = "TemplateNotFoundError";
  }
}
