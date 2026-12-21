import type { Problem } from '@tailgrain/shared';

export class FileProblem extends Error {
  readonly problem: Problem;

  constructor(problem: Problem, options?: ErrorOptions) {
    super(`${problem.code}${problem.file ? `: ${problem.file}` : ''}`, options);
    this.name = 'FileProblem';
    this.problem = problem;
  }
}
