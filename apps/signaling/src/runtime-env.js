import './config.js';
import { OtpRoom, Session, Limiter } from './index.js';
import { InMemoryDONamespace } from './in-memory-do.js';
import { socketStorage } from './http/websocket.js';
import { createLogger } from './logger.js';

const log = createLogger('RuntimeEnv');

export function createRuntimeEnv() {
  const env = {
    TURN_SECRET: process.env.TURN_SECRET,
    TURN_DOMAIN: process.env.TURN_DOMAIN,
    EXPRESSTURN_USERNAME: process.env.EXPRESSTURN_USERNAME,
    EXPRESSTURN_PASSWORD: process.env.EXPRESSTURN_PASSWORD,
    EXPRESSTURN_URLS: process.env.EXPRESSTURN_URLS,
    createWebSocketPair: () => {
      const store = socketStorage.getStore();
      if (store?.serverSide) {
        return [store.serverSide, store.serverSide];
      }
      throw new Error('createWebSocketPair called outside of socketStorage context');
    },
  };

  const hasExpressTurn = Boolean(env.EXPRESSTURN_USERNAME && env.EXPRESSTURN_PASSWORD);
  const hasHmacTurn = Boolean(env.TURN_DOMAIN && env.TURN_SECRET);
  if (!hasExpressTurn && !hasHmacTurn) {
    log.warn('No TURN credentials configured. Only STUN servers will be advertised; NAT traversal may fail.');
  }

  env.OTP_ROOM = new InMemoryDONamespace(OtpRoom, env);
  env.SESSION = new InMemoryDONamespace(Session, env);
  env.LIMITER = new InMemoryDONamespace(Limiter, env);

  return env;
}
