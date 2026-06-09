#!/usr/bin/env node
import { createProgram } from '../src/index.js';

const program = createProgram();
program.parseAsync(process.argv).catch(() => {
  process.exit(3);
});
