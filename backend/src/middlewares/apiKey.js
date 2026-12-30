import * as navigation from '../repositories/postgres/navigation.js';
import { hashKey } from '../services/nav/keys.js';
import { unauthenticated } from '../utils/errors.js';

export function apiKey({ openDriverApp = false } = {}) {
  return async (req, _res, next) => {
    const key = req.get('x-api-key');
    let client = null;
    if (!key) client = openDriverApp ? await navigation.driverAppClient() : null;
    else if (key.length <= 200) client = await navigation.findClientByKeyHash(hashKey(key));
    if (!client) throw unauthenticated('A valid API key is required in the X-API-Key header.');
    req.navClient = client;
    next();
  };
}
