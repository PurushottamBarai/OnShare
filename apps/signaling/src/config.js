import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const REPO_ROOT = path.resolve(__dirname, '../../..');
export const DIST_DIR = path.resolve(__dirname, '../../web/dist');

// Load local development secrets from the repo-root .env file.
// Existing process environment variables always take precedence (by default),
// so production deployments should inject secrets via the platform (Render/CI).
dotenv.config({ path: path.join(REPO_ROOT, '.env') });
