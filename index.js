const JSON_HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
const SESSION_SECONDS = 60 * 60 * 24 * 7;
const encoder = new TextEncoder();

function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), { status, headers: { ...JSON_HEADERS, ...extra } });
}
function fail(message, status = 400) { return json({ error: message }, status); }
function now() { return Math.floor(Date.now() / 1000); }
function uuid() { return crypto.randomUUID(); }
function b64(bytes) {
  let s = "";
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/g, "");
}
function unb64(s) {
  const v = s.replaceAll("-", "+").replaceAll("_", "/");
  const bin = atob(v + "=".repeat((4 - v.length % 4) % 4));
  return Uint8Array.from(bin, c => c.charCodeAt(0));
}
async function sha256(value) {
  return b64(await crypto.subtle.digest("SHA-256", encoder.encode(value)));
}
function randomToken(bytes = 32) {
  const value = new Uint8Array(bytes);
  crypto.getRandomValues(value);
  return b64(value);
}
async function pbkdf2(password, salt) {
  const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt: unb64(salt), iterations: 260000, hash: "SHA-256" }, key, 256);
  return b64(bits);
}
async function encryptSecret(env, value) {
  const keyBytes = unb64(env.TOKEN_ENCRYPTION_KEY || "");
  if (keyBytes.length !== 32) throw new Error("TOKEN_ENCRYPTION_KEY precisa ter 32 bytes em base64url.");
  const key = await crypto.subtle.importKey("raw", keyBytes, "AES-GCM", false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, encoder.encode(value));
  return `${b64(iv)}.${b64(cipher)}`;
}
async function decryptSecret(env, packed) {
  if (!packed) return null;
  const [ivText, cipherText] = packed.split(".");
  const keyBytes = unb64(env.TOKEN_ENCRYPTION_KEY || "");
  if (keyBytes.length !== 32) throw new Error("Chave de criptografia inválida.");
  const key = await crypto.subtle.importKey("raw", keyBytes, "AES-GCM", false, ["decrypt"]);
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(ivText) }, key, unb64(cipherText));
  return new TextDecoder().decode(plain);
}
function cookieValue(request, name) {
  const header = request.headers.get("cookie") || "";
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return null;
}
function sessionCookie(token, maxAge = SESSION_SECONDS) {
  return `__Host-vertice=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}
function clearCookie() { return "__Host-vertice=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0"; }
function baseUrl(env, request) { return (env.PUBLIC_APP_URL || new URL(request.url).origin).replace(/\/$/, ""); }
function safeText(value, max) { return String(value ?? "").trim().slice(0, max); }
function validEmail(value) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) && value.length <= 190; }
function moneyCents(value) {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < 0 || amount > 50000) return null;
  return Math.round(amount * 100);
}
function phoneDigits(value) { const digits = String(value || "").replace(/\D/g, "").slice(0, 13); return digits && digits.length <= 11 ? `55${digits}` : digits; }
function sameOrigin(request) {
  const origin = request.headers.get("origin");
  return !origin || origin === new URL(request.url).origin;
}
async function rateLimit(request, env, route, max = 12, windowSeconds = 600) {
  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  await env.DB.prepare("DELETE FROM rate_limits WHERE window_start < ?").bind(now() - 86400).run();
  const key = await sha256(`${env.SESSION_SECRET || "local"}:${route}:${ip}`);
  const current = now();
  const cutoff = current - windowSeconds;
  await env.DB.prepare(`INSERT INTO rate_limits (key, window_start, count) VALUES (?, ?, 1)
    ON CONFLICT(key) DO UPDATE SET
      count = CASE WHEN window_start < ? THEN 1 ELSE count + 1 END,
      window_start = CASE WHEN window_start < ? THEN ? ELSE window_start END`)
    .bind(key, current, cutoff, cutoff, current).run();
  const row = await env.DB.prepare("SELECT count, window_start FROM rate_limits WHERE key = ?").bind(key).first();
  return !!row && row.count <= max;
}
async function getUser(request, env) {
  const token = cookieValue(request, "__Host-vertice");
  if (!token) return null;
  const tokenHash = await sha256(token);
  const row = await env.DB.prepare(`SELECT u.id,u.email,u.name,u.role,u.mp_user_id,u.mp_expires_at
    FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>?`)
    .bind(tokenHash, now()).first();
  return row || null;
}
async function requireUser(request, env) {
  const user = await getUser(request, env);
  return user ? { user } : { response: fail("Entre na sua conta para continuar.", 401) };
}
async function createSession(userId, env) {
  const token = randomToken(32);
  const tokenHash = await sha256(token);
  const timestamp = now();
  await env.DB.prepare("INSERT INTO sessions (token_hash,user_id,expires_at,created_at) VALUES (?,?,?,?)")
    .bind(tokenHash, userId, timestamp + SESSION_SECONDS, timestamp).run();
  return token;
}
async function rateSafeText(request, env, route) {
  return rateLimit(request, env, route, 15, 600);
}
async function handleRegister(request, env) {
  if (!sameOrigin(request)) return fail("Origem não autorizada.", 403);
  if (!await rateSafeText(request, env, "register")) return fail("Muitas tentativas. Tente novamente em alguns minutos.", 429);
  const body = await request.json().catch(() => null);
  if (!body) return fail("Dados inválidos.");
  const name = safeText(body.name, 70);
  const email = safeText(body.email, 190).toLowerCase();
  const password = String(body.password || "");
  const ownerCode = String(body.owner_code || "");
  if (name.length < 2 || !validEmail(email) || password.length < 10 || password.length > 128) {
    return fail("Informe nome, e-mail válido e senha com pelo menos 10 caracteres.");
  }
  const exists = await env.DB.prepare("SELECT id FROM users WHERE email=?").bind(email).first();
  if (exists) return fail("Este e-mail já possui cadastro.", 409);
  const id = uuid();
  const salt = randomToken(16);
  const hash = await pbkdf2(password, salt);
  const adminEmail = safeText(env.ADMIN_EMAIL, 190).toLowerCase();
  let role = "seller";
  if (adminEmail && email === adminEmail) {
    if (!env.ADMIN_BOOTSTRAP_CODE || ownerCode !== env.ADMIN_BOOTSTRAP_CODE) return fail("Este e-mail é reservado ao administrador. Informe o código de ativação configurado no servidor.", 403);
    role = "admin";
  }
  await env.DB.prepare("INSERT INTO users (id,email,name,password_hash,password_salt,role,created_at) VALUES (?,?,?,?,?,?,?)")
    .bind(id, email, name, hash, salt, role, now()).run();
  const token = await createSession(id, env);
  return json({ user: { id, email, name, role, mp_user_id: null } }, 201, { "set-cookie": sessionCookie(token) });
}
async function handleLogin(request, env) {
  if (!sameOrigin(request)) return fail("Origem não autorizada.", 403);
  if (!await rateSafeText(request, env, "login")) return fail("Muitas tentativas. Tente novamente em alguns minutos.", 429);
  const body = await request.json().catch(() => null);
  const email = safeText(body?.email, 190).toLowerCase();
  const password = String(body?.password || "");
  const row = await env.DB.prepare("SELECT id,email,name,role,password_hash,password_salt,mp_user_id FROM users WHERE email=?")
    .bind(email).first();
  if (!row || password.length > 128 || await pbkdf2(password, row.password_salt) !== row.password_hash) {
    return fail("E-mail ou senha incorretos.", 401);
  }
  const token = await createSession(row.id, env);
  return json({ user: { id: row.id, email: row.email, name: row.name, role: row.role, mp_user_id: row.mp_user_id } }, 200, { "set-cookie": sessionCookie(token) });
}
async function handleLogout(request, env) {
  if (!sameOrigin(request)) return fail("Origem não autorizada.",403);
  const token = cookieValue(request, "__Host-vertice");
  if (token) await env.DB.prepare("DELETE FROM sessions WHERE token_hash=?").bind(await sha256(token)).run();
  return json({ ok: true }, 200, { "set-cookie": clearCookie() });
}
async function mpOauthStart(request, env) {
  const auth = await requireUser(request, env);
  if (auth.response) return auth.response;
  if (!env.MP_CLIENT_ID || !env.MP_CLIENT_SECRET) return fail("A integração Mercado Pago ainda não foi configurada pelo administrador.", 503);
  const state = randomToken(32);
  const redirect = `${baseUrl(env, request)}/api/mp/callback`;
  const usePkce = env.MP_PKCE_ENABLED === "true";
  let verifierEnc = null, challenge = null;
  if (usePkce) {
    const verifier = randomToken(48);
    verifierEnc = await encryptSecret(env,verifier);
    challenge = b64(await crypto.subtle.digest("SHA-256",encoder.encode(verifier)));
  }
  await env.DB.prepare("INSERT INTO oauth_states (state_hash,user_id,code_verifier_enc,expires_at) VALUES (?,?,?,?)")
    .bind(await sha256(state), auth.user.id, verifierEnc, now() + 600).run();
  const url = new URL("https://auth.mercadopago.com/authorization");
  url.searchParams.set("client_id", env.MP_CLIENT_ID);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("platform_id", "mp");
  url.searchParams.set("state", state);
  url.searchParams.set("redirect_uri", redirect);
  if (usePkce) { url.searchParams.set("code_challenge",challenge); url.searchParams.set("code_challenge_method","S256"); }
  return Response.redirect(url.toString(), 302);
}
async function mpOauthCallback(request, env) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const error = url.searchParams.get("error");
  if (error || !code || !state || !env.MP_CLIENT_ID || !env.MP_CLIENT_SECRET) {
    return Response.redirect(`${baseUrl(env, request)}/?mp=error`, 302);
  }
  const stateHash = await sha256(state);
  const stateRow = await env.DB.prepare("SELECT user_id,code_verifier_enc FROM oauth_states WHERE state_hash=? AND expires_at>? ")
    .bind(stateHash, now()).first();
  await env.DB.prepare("DELETE FROM oauth_states WHERE state_hash=?").bind(stateHash).run();
  if (!stateRow) return Response.redirect(`${baseUrl(env, request)}/?mp=expired`, 302);
  const redirect = `${baseUrl(env, request)}/api/mp/callback`;
  const tokenPayload = { client_id: env.MP_CLIENT_ID, client_secret: env.MP_CLIENT_SECRET, code, grant_type: "authorization_code", redirect_uri: redirect, test_token: String(env.MP_TEST_MODE === "true") };
  if (stateRow.code_verifier_enc) tokenPayload.code_verifier = await decryptSecret(env,stateRow.code_verifier_enc);
  const tokenResponse = await fetch("https://api.mercadopago.com/oauth/token", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(tokenPayload)
  });
  const tokens = await tokenResponse.json().catch(() => ({}));
  if (!tokenResponse.ok || !tokens.access_token || !tokens.refresh_token) {
    return Response.redirect(`${baseUrl(env, request)}/?mp=error`, 302);
  }
  const accessEnc = await encryptSecret(env, tokens.access_token);
  const refreshEnc = await encryptSecret(env, tokens.refresh_token);
  const mpUserId = String(tokens.user_id || "");
  const linked = await env.DB.prepare("SELECT id FROM users WHERE mp_user_id=? AND id<>? LIMIT 1").bind(mpUserId,stateRow.user_id).first();
  if (linked) return Response.redirect(`${baseUrl(env, request)}/?mp=already-linked`,302);
  await env.DB.prepare(`UPDATE users SET mp_access_enc=?,mp_refresh_enc=?,mp_user_id=?,mp_expires_at=? WHERE id=?`)
    .bind(accessEnc, refreshEnc, mpUserId, now() + Number(tokens.expires_in || 15552000), stateRow.user_id).run();
  return Response.redirect(`${baseUrl(env, request)}/?mp=connected`, 302);
}
async function sellerAccessToken(env, sellerId) {
  const row = await env.DB.prepare("SELECT mp_access_enc,mp_refresh_enc,mp_expires_at FROM users WHERE id=?").bind(sellerId).first();
  if (!row?.mp_access_enc) throw new Error("Este vendedor ainda não conectou o Mercado Pago.");
  if (Number(row.mp_expires_at || 0) > now() + 14 * 86400) return decryptSecret(env, row.mp_access_enc);
  if (!row.mp_refresh_enc || !env.MP_CLIENT_ID || !env.MP_CLIENT_SECRET) throw new Error("A conexão do vendedor expirou. Peça para conectar novamente.");
  const refreshToken = await decryptSecret(env, row.mp_refresh_enc);
  const response = await fetch("https://api.mercadopago.com/oauth/token", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_id: env.MP_CLIENT_ID, client_secret: env.MP_CLIENT_SECRET, grant_type: "refresh_token", refresh_token: refreshToken })
  });
  const tokens = await response.json().catch(() => ({}));
  if (!response.ok || !tokens.access_token || !tokens.refresh_token) throw new Error("Não foi possível renovar a conexão Mercado Pago. Reconecte sua conta.");
  await env.DB.prepare("UPDATE users SET mp_access_enc=?,mp_refresh_enc=?,mp_expires_at=? WHERE id=?")
    .bind(await encryptSecret(env, tokens.access_token), await encryptSecret(env, tokens.refresh_token), now() + Number(tokens.expires_in || 15552000), sellerId).run();
  return tokens.access_token;
}
async function listProducts(request, env) {
  const url = new URL(request.url);
  const q = safeText(url.searchParams.get("q"), 70);
  const kind = url.searchParams.get("kind");
  const category = safeText(url.searchParams.get("category"), 40);
  let sql = `SELECT p.id,p.title,p.description,p.category,p.kind,p.price_cents,p.city,p.state,p.whatsapp,p.featured_until,p.created_at,u.name seller_name,u.role seller_role,
    CASE WHEN u.mp_user_id IS NOT NULL OR (u.role='admin' AND ?=1) THEN 1 ELSE 0 END checkout_available
    FROM products p JOIN users u ON u.id=p.seller_id WHERE p.status='published'`;
  const params = [env.MP_ACCESS_TOKEN && env.MP_USER_ID ? 1 : 0];
  if (q) { sql += " AND (p.title LIKE ? OR p.description LIKE ? OR p.city LIKE ?)"; params.push(`%${q}%`,`%${q}%`,`%${q}%`); }
  if (kind === "digital" || kind === "local") { sql += " AND p.kind=?"; params.push(kind); }
  if (category) { sql += " AND p.category=?"; params.push(category); }
  sql += " ORDER BY CASE WHEN p.featured_until > ? THEN 0 ELSE 1 END, p.created_at DESC LIMIT 80";
  params.push(now());
  const results = await env.DB.prepare(sql).bind(...params).all();
  return json({ products: results.results || [] });
}
async function createProduct(request, env, user) {
  if (!sameOrigin(request)) return fail("Origem não autorizada.", 403);
  if (!await rateLimit(request,env,"create-product",8,3600)) return fail("Limite de publicações atingido por enquanto. Tente novamente mais tarde.",429);
  const length = Number(request.headers.get("content-length") || 0);
  const maxBytes = Math.max(1, Number(env.MAX_UPLOAD_MB || 20)) * 1024 * 1024;
  if (length > maxBytes + 1024 * 1024) return fail("Arquivo acima do limite permitido.", 413);
  const form = await request.formData();
  const title = safeText(form.get("title"), 90);
  const description = safeText(form.get("description"), 3000);
  const category = safeText(form.get("category"), 40) || "Outros";
  const kind = form.get("kind") === "digital" ? "digital" : "local";
  const price = moneyCents(form.get("price"));
  const city = safeText(form.get("city"), 70);
  const state = safeText(form.get("state"), 2).toUpperCase();
  const whatsapp = phoneDigits(form.get("whatsapp"));
  const file = form.get("file");
  if (title.length < 4 || description.length < 15 || price === null || price <= 0) return fail("Preencha título, descrição e preço válido.");
  if (kind === "local" && (!city || !/^[A-Z]{2}$/.test(state) || whatsapp.length < 10)) return fail("Para ofertas locais, informe cidade, UF e WhatsApp com DDD.");
  if (kind === "digital" && user.role !== "admin" && !user.mp_user_id) return fail("Conecte sua conta Mercado Pago antes de publicar produtos digitais com entrega automática.",409);
  if (kind === "digital" && user.role === "admin" && !user.mp_user_id && !(env.MP_ACCESS_TOKEN && env.MP_USER_ID)) return fail("Configure a conta de recebimento da plataforma antes de publicar produtos digitais.",409);
  if (kind === "digital" && (!file || typeof file.arrayBuffer !== "function" || file.size < 1)) return fail("Envie o arquivo digital que será liberado após a confirmação do pagamento.");
  if (kind === "digital" && file.size > maxBytes) return fail(`O arquivo deve ter no máximo ${Math.floor(maxBytes / 1024 / 1024)} MB.`, 413);
  const id = uuid();
  let fileKey = null, fileName = null, fileMime = null;
  if (kind === "digital") {
    fileName = safeText(file.name, 120).replace(/[\r\n"\\/]/g, "_") || "arquivo.bin";
    fileMime = safeText(file.type, 100) || "application/octet-stream";
    fileKey = `digital/${user.id}/${id}`;
    await env.FILES.put(fileKey, await file.arrayBuffer(), { httpMetadata: { contentType: "application/octet-stream" }, customMetadata: { originalName: fileName, owner: user.id } });
  }
  await env.DB.prepare(`INSERT INTO products (id,seller_id,title,description,category,kind,price_cents,city,state,whatsapp,file_key,file_name,file_mime,status,created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,'published',?)`)
    .bind(id,user.id,title,description,category,kind,price,city || null,state || null,whatsapp || null,fileKey,fileName,fileMime,now()).run();
  return json({ product: { id,title,description,category,kind,price_cents:price,city,state,whatsapp } }, 201);
}
async function createLead(request, env) {
  if (!sameOrigin(request)) return fail("Origem não autorizada.", 403);
  if (!await rateLimit(request, env, "lead", 8, 600)) return fail("Muitas solicitações. Tente novamente mais tarde.", 429);
  const body = await request.json().catch(() => null);
  const productId = safeText(body?.product_id, 50);
  const name = safeText(body?.name, 80);
  const phone = phoneDigits(body?.phone);
  const message = safeText(body?.message, 1000);
  if (!productId || name.length < 2 || phone.length < 10 || message.length < 5) return fail("Preencha nome, telefone e mensagem.");
  const product = await env.DB.prepare("SELECT id,seller_id,status,kind FROM products WHERE id=?").bind(productId).first();
  if (!product || product.status !== "published" || product.kind !== "local") return fail("Esta oferta não está disponível.", 404);
  await env.DB.prepare("INSERT INTO leads (id,product_id,seller_id,customer_name,customer_phone,message,created_at) VALUES (?,?,?,?,?,?,?)")
    .bind(uuid(),product.id,product.seller_id,name,phone,message,now()).run();
  return json({ ok: true, message: "Pedido enviado ao vendedor." }, 201);
}
async function createCheckout(request, env, user) {
  if (!sameOrigin(request)) return fail("Origem não autorizada.", 403);
  const body = await request.json().catch(() => null);
  const productId = safeText(body?.product_id, 50);
  const buyerEmail = safeText(body?.email, 190).toLowerCase();
  if (!productId || !validEmail(buyerEmail)) return fail("Informe um e-mail válido para identificar o pedido.");
  const product = await env.DB.prepare(`SELECT p.*,u.role seller_role,u.mp_user_id FROM products p JOIN users u ON p.seller_id=u.id WHERE p.id=? AND p.status='published'`)
    .bind(productId).first();
  if (!product) return fail("Oferta não encontrada.", 404);
  if (product.kind === "digital" && !product.file_key) return fail("O arquivo deste produto ainda não está disponível.", 409);
  let sellerToken, fee = 0;
  try {
    if (product.seller_role === "admin") {
      const adminToken = await env.DB.prepare("SELECT mp_user_id FROM users WHERE id=?").bind(product.seller_id).first();
      sellerToken = adminToken?.mp_user_id ? await sellerAccessToken(env,product.seller_id) : env.MP_ACCESS_TOKEN;
      if (!sellerToken || (!adminToken?.mp_user_id && !env.MP_USER_ID)) return fail("A conta de recebimento da plataforma ainda não foi configurada por completo.", 503);
    } else {
      if (!product.mp_user_id) return fail("O vendedor ainda não conectou o Mercado Pago. Use o contato direto da oferta.", 409);
      sellerToken = await sellerAccessToken(env, product.seller_id);
      const bps = Math.min(2000, Math.max(0, Number(env.PLATFORM_FEE_BPS || 800)));
      fee = Math.round(product.price_cents * bps / 10000);
    }
  } catch (error) {
    return fail(error.message || "Não foi possível preparar o pagamento.", 409);
  }
  const orderId = uuid();
  const timestamp = now();
  await env.DB.prepare(`INSERT INTO orders (id,product_id,seller_id,buyer_email,price_cents,fee_cents,status,created_at,updated_at)
    VALUES (?,?,?,?,?,?,'pending',?,?)`).bind(orderId,product.id,product.seller_id,buyerEmail || null,product.price_cents,fee,timestamp,timestamp).run();
  const root = baseUrl(env, request);
  const preference = {
    items: [{ id: product.id, title: product.title.slice(0, 120), description: product.description.slice(0, 250), quantity: 1, currency_id: "BRL", unit_price: product.price_cents / 100 }],
    external_reference: orderId,
    notification_url: `${root}/api/webhooks/mercadopago`,
    back_urls: { success: `${root}/pedido.html?id=${orderId}`, pending: `${root}/pedido.html?id=${orderId}`, failure: `${root}/pedido.html?id=${orderId}` },
    auto_return: "approved",
    statement_descriptor: "VERTICE",
    payer: { email: buyerEmail },
    metadata: { order_id: orderId, product_id: product.id }
  };
  if (fee > 0) preference.marketplace_fee = fee / 100;
  const mpResponse = await fetch("https://api.mercadopago.com/checkout/preferences", {
    method: "POST", headers: { authorization: `Bearer ${sellerToken}`, "content-type": "application/json" }, body: JSON.stringify(preference)
  });
  const result = await mpResponse.json().catch(() => ({}));
  if (!mpResponse.ok || !result.init_point) {
    await env.DB.prepare("UPDATE orders SET status='rejected',updated_at=? WHERE id=?").bind(now(),orderId).run();
    return fail("O Mercado Pago não criou o checkout. Confira a configuração da conta e tente novamente.", 502);
  }
  await env.DB.prepare("UPDATE orders SET preference_id=?,updated_at=? WHERE id=?").bind(result.id || null,now(),orderId).run();
  return json({ checkout_url: result.init_point, order_id: orderId });
}
async function createBoost(request, env, user) {
  if (!sameOrigin(request)) return fail("Origem não autorizada.",403);
  const body = await request.json().catch(() => ({}));
  const productId = safeText(body.product_id,50);
  const product = await env.DB.prepare("SELECT id,title,seller_id,featured_until,status FROM products WHERE id=? AND seller_id=?")
    .bind(productId,user.id).first();
  if (!product || product.status !== "published") return fail("Oferta publicada não encontrada.",404);
  if (Number(product.featured_until || 0) > now()) return fail("Esta oferta já está em destaque.",409);
  const priceCents = Math.max(100,Number(env.BOOST_PRICE_CENTS || 990));
  const days = Math.min(30,Math.max(1,Number(env.BOOST_DAYS || 7)));
  const orderId = uuid();
  const admin = await env.DB.prepare("SELECT id,mp_user_id FROM users WHERE role='admin' ORDER BY created_at LIMIT 1").first();
  if (!admin) return fail("Administrador da plataforma não configurado.",503);
  const platformToken = admin.mp_user_id ? await sellerAccessToken(env,admin.id) : env.MP_ACCESS_TOKEN;
  if (!platformToken || (!admin.mp_user_id && !env.MP_USER_ID)) return fail("A conta de recebimento da plataforma ainda não foi conectada/configurada.",503);
  const timestamp = now();
  await env.DB.prepare(`INSERT INTO orders (id,product_id,seller_id,buyer_email,price_cents,fee_cents,order_type,boost_days,status,created_at,updated_at)
    VALUES (?,?,?,?,?,0,'boost',?,'pending',?,?)`).bind(orderId,product.id,admin.id,user.email,priceCents,days,timestamp,timestamp).run();
  const root = baseUrl(env,request);
  const preference = {
    items:[{id:`boost-${product.id}`,title:`Destaque Vértice · ${product.title.slice(0,70)}`,description:`Oferta em destaque por ${days} dias. O destaque aumenta a visibilidade na vitrine, mas não garante vendas.`,quantity:1,currency_id:"BRL",unit_price:priceCents/100}],
    external_reference:orderId,
    notification_url:`${root}/api/webhooks/mercadopago`,
    back_urls:{success:`${root}/pedido.html?id=${orderId}`,pending:`${root}/pedido.html?id=${orderId}`,failure:`${root}/pedido.html?id=${orderId}`},
    auto_return:"approved",
    statement_descriptor:"VERTICE",
    payer:{email:user.email},
    metadata:{order_id:orderId,product_id:product.id,order_type:"boost"}
  };
  const response = await fetch("https://api.mercadopago.com/checkout/preferences",{method:"POST",headers:{authorization:`Bearer ${platformToken}`,"content-type":"application/json"},body:JSON.stringify(preference)});
  const result = await response.json().catch(()=>({}));
  if (!response.ok || !result.init_point) {
    await env.DB.prepare("UPDATE orders SET status='rejected',updated_at=? WHERE id=?").bind(now(),orderId).run();
    return fail("Não foi possível criar o pagamento do destaque.",502);
  }
  await env.DB.prepare("UPDATE orders SET preference_id=?,updated_at=? WHERE id=?").bind(result.id || null,now(),orderId).run();
  return json({checkout_url:result.init_point,order_id:orderId});
}

async function verifyMpSignature(request, env, dataId) {
  const secret = env.MP_WEBHOOK_SECRET;
  if (!secret) return false;
  const header = request.headers.get("x-signature") || "";
  const requestId = request.headers.get("x-request-id") || "";
  const parts = Object.fromEntries(header.split(",").map(p => p.trim().split("=",2)));
  if (!parts.ts || !parts.v1 || !dataId) return false;
  const manifestParts = [];
  if (dataId) manifestParts.push(`id:${dataId}`);
  if (requestId) manifestParts.push(`request-id:${requestId}`);
  if (parts.ts) manifestParts.push(`ts:${parts.ts}`);
  const manifest = `${manifestParts.join(";")};`;
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const digest = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(manifest)));
  const expected = [...digest].map(b => b.toString(16).padStart(2,"0")).join("");
  if (expected.length !== parts.v1.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ parts.v1.charCodeAt(i);
  return diff === 0;
}
async function handleWebhook(request, env) {
  const url = new URL(request.url);
  const body = await request.json().catch(() => ({}));
  const dataId = url.searchParams.get("data.id") || body?.data?.id || "";
  if (!await verifyMpSignature(request, env, String(dataId))) return fail("Assinatura do webhook inválida.", 401);
  const topic = url.searchParams.get("topic") || body?.type;
  if (topic && !["payment","payments"].includes(topic)) return json({ received: true });
  if (!dataId) return fail("Identificador do pagamento ausente.");

  // O user_id do webhook identifica a conta Mercado Pago que recebeu o pagamento.
  // Com ele encontramos o vendedor conectado sem testar tokens de outras contas.
  const collectorId = String(body?.user_id || "");
  let seller = collectorId
    ? await env.DB.prepare("SELECT id,role FROM users WHERE mp_user_id=? LIMIT 1").bind(collectorId).first()
    : null;
  if (!seller && env.MP_USER_ID && collectorId === String(env.MP_USER_ID)) {
    seller = await env.DB.prepare("SELECT id,role FROM users WHERE role='admin' ORDER BY created_at LIMIT 1").first();
  }
  if (!seller) return json({ received: true, matched: false });

  let token = null;
  if (seller.role === "admin") {
    const owner = await env.DB.prepare("SELECT mp_user_id FROM users WHERE id=?").bind(seller.id).first();
    token = owner?.mp_user_id ? await sellerAccessToken(env,seller.id).catch(() => null) : env.MP_ACCESS_TOKEN;
  } else {
    token = await sellerAccessToken(env,seller.id).catch(() => null);
  }
  if (!token) return fail("Conta recebedora indisponível.",503);
  const paymentResponse = await fetch(`https://api.mercadopago.com/v1/payments/${encodeURIComponent(dataId)}`, { headers: { authorization: `Bearer ${token}` } });
  const payment = await paymentResponse.json().catch(() => ({}));
  if (!paymentResponse.ok || !payment.external_reference) return fail("Pagamento não localizado na conta recebedora.",400);
  if (payment.collector_id && String(payment.collector_id) !== collectorId) return fail("Conta recebedora do pagamento não confere.",400);
  const order = await env.DB.prepare("SELECT id,seller_id,product_id,price_cents,status,order_type,boost_days FROM orders WHERE id=? AND seller_id=?").bind(String(payment.external_reference),seller.id).first();
  if (!order) return json({ received: true, matched: false });
  const paidCents = Math.round(Number(payment.transaction_amount || 0) * 100);
  if (payment.currency_id !== "BRL" || paidCents < order.price_cents) return fail("Valor do pagamento não confere.",400);
  const map = { approved: "approved", rejected: "rejected", cancelled: "cancelled", refunded: "refunded", charged_back: "refunded" };
  const status = map[payment.status] || "pending";
  const wasApproved = order.status === "approved";
  await env.DB.prepare("UPDATE orders SET status=?,payment_id=?,updated_at=? WHERE id=?")
    .bind(status,String(dataId),now(),order.id).run();
  if (order.order_type === "boost") {
    // Webhooks podem ser repetidos; uma aprovação duplicada não deve renovar o destaque.
    if (status === "approved" && !wasApproved) {
      const until = now() + Number(order.boost_days || 7) * 86400;
      await env.DB.prepare("UPDATE products SET featured_until=? WHERE id=?").bind(until,order.product_id).run();
    } else if (status === "refunded") {
      await env.DB.prepare("UPDATE products SET featured_until=? WHERE id=?").bind(now(),order.product_id).run();
    }
  }
  return json({ received: true, status });
}
async function getOrder(request, env, orderId) {
  const order = await env.DB.prepare(`SELECT o.id,o.status,o.price_cents,o.order_type,o.created_at,p.title,p.kind,p.file_key
    FROM orders o JOIN products p ON p.id=o.product_id WHERE o.id=?`).bind(orderId).first();
  if (!order) return fail("Pedido não encontrado.",404);
  const isBoost = order.order_type === "boost";
  return json({ order: { id: order.id,status: order.status,price_cents: order.price_cents,type: order.order_type,title: isBoost ? `Destaque de ${order.title}` : order.title,kind: isBoost ? "service" : order.kind,download_url: !isBoost && order.status === "approved" && order.kind === "digital" ? `/api/download/${order.id}` : null } });
}
async function downloadOrder(request, env, orderId) {
  const row = await env.DB.prepare(`SELECT o.status,o.order_type,p.file_key,p.file_name FROM orders o JOIN products p ON p.id=o.product_id WHERE o.id=?`).bind(orderId).first();
  if (!row || row.order_type !== "sale" || row.status !== "approved" || !row.file_key) return fail("O arquivo só fica disponível depois da confirmação da compra correspondente.",403);
  const object = await env.FILES.get(row.file_key);
  if (!object) return fail("Arquivo não encontrado. Entre em contato com o vendedor.",404);
  const name = String(row.file_name || "produto-digital.bin").replace(/[\r\n"\\]/g,"_");
  return new Response(object.body, { headers: {
    "content-type": "application/octet-stream",
    "content-disposition": `attachment; filename="${name}"; filename*=UTF-8''${encodeURIComponent(name)}`,
    "cache-control": "private, no-store",
    "x-content-type-options": "nosniff"
  }});
}
async function updateProduct(request, env, user, productId) {
  if (!sameOrigin(request)) return fail("Origem não autorizada.",403);
  const body = await request.json().catch(() => ({}));
  const status = ["published","paused"].includes(body.status) ? body.status : null;
  if (!status) return fail("Status inválido.");
  const result = user.role === "admin"
    ? await env.DB.prepare("UPDATE products SET status=? WHERE id=?").bind(status,productId).run()
    : await env.DB.prepare("UPDATE products SET status=? WHERE id=? AND seller_id=?").bind(status,productId,user.id).run();
  return result.meta.changes ? json({ ok:true }) : fail("Oferta não encontrada.",404);
}
async function dashboard(request, env, user) {
  const [summary, products, leads, recentOrders, adminProducts] = await Promise.all([
    env.DB.prepare(`SELECT COUNT(*) total_orders,COALESCE(SUM(price_cents),0) gross_cents,
      COALESCE(SUM(fee_cents),0) fees_cents FROM orders WHERE seller_id=? AND status='approved' AND order_type='sale'`).bind(user.id).first(),
    env.DB.prepare(`SELECT id,title,kind,price_cents,status,city,state,featured_until,created_at FROM products WHERE seller_id=? ORDER BY created_at DESC LIMIT 30`).bind(user.id).all(),
    env.DB.prepare(`SELECT l.id,l.customer_name,l.customer_phone,l.message,l.status,l.created_at,p.title product_title FROM leads l JOIN products p ON p.id=l.product_id WHERE l.seller_id=? ORDER BY l.created_at DESC LIMIT 40`).bind(user.id).all(),
    env.DB.prepare(`SELECT o.id,o.price_cents,o.status,o.created_at,p.title product_title FROM orders o JOIN products p ON p.id=o.product_id WHERE o.seller_id=? AND o.order_type='sale' ORDER BY o.created_at DESC LIMIT 20`).bind(user.id).all(),
    user.role === "admin" ? env.DB.prepare(`SELECT p.id,p.title,p.kind,p.price_cents,p.status,p.city,p.state,p.created_at,u.name seller_name FROM products p JOIN users u ON u.id=p.seller_id WHERE u.role='seller' ORDER BY p.created_at DESC LIMIT 60`).all() : Promise.resolve({ results: [] })
  ]);
  let platform = null;
  if (user.role === "admin") {
    platform = await env.DB.prepare(`SELECT SUM(CASE WHEN order_type='sale' AND fee_cents>0 THEN 1 ELSE 0 END) total,COALESCE(SUM(CASE WHEN order_type='sale' THEN fee_cents ELSE 0 END),0) commission_cents,COALESCE(SUM(CASE WHEN order_type='boost' THEN price_cents ELSE 0 END),0) boost_cents,SUM(CASE WHEN order_type='boost' THEN 1 ELSE 0 END) boost_orders FROM orders WHERE status='approved'`).first();
  }
  return json({ summary, platform, products: products.results || [], leads: leads.results || [], orders: recentOrders.results || [], admin_products: adminProducts.results || [] });
}
async function updateLead(request, env, user, leadId) {
  if (!sameOrigin(request)) return fail("Origem não autorizada.",403);
  const body = await request.json().catch(() => ({}));
  const status = ["new","contacted","closed"].includes(body.status) ? body.status : null;
  if (!status) return fail("Status inválido.");
  const result = await env.DB.prepare("UPDATE leads SET status=? WHERE id=? AND seller_id=?").bind(status,leadId,user.id).run();
  return result.meta.changes ? json({ ok:true }) : fail("Contato não encontrado.",404);
}
async function apiRouter(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();
  if (path === "/api/health" && method === "GET") return json({ ok:true, service:"vertice-edge", time:now() });
  if (path === "/api/config" && method === "GET") {
    const owner = await env.DB.prepare("SELECT mp_user_id FROM users WHERE role='admin' ORDER BY created_at LIMIT 1").first();
    return json({ fee_bps: Number(env.PLATFORM_FEE_BPS || 800), max_upload_mb: Number(env.MAX_UPLOAD_MB || 20), boost_price_cents: Number(env.BOOST_PRICE_CENTS || 990), boost_days: Number(env.BOOST_DAYS || 7), payments_configured: !!(env.MP_CLIENT_ID && env.MP_CLIENT_SECRET && env.MP_WEBHOOK_SECRET), owner_checkout_configured: !!(owner?.mp_user_id || (env.MP_ACCESS_TOKEN && env.MP_USER_ID)) });
  }
  if (path === "/api/register" && method === "POST") return handleRegister(request,env);
  if (path === "/api/login" && method === "POST") return handleLogin(request,env);
  if (path === "/api/logout" && method === "POST") return handleLogout(request,env);
  if (path === "/api/me" && method === "GET") {
    const user = await getUser(request,env);
    return json({ user: user || null });
  }
  if (path === "/api/products" && method === "GET") return listProducts(request,env);
  if (path === "/api/products" && method === "POST") {
    const auth = await requireUser(request,env); if (auth.response) return auth.response;
    return createProduct(request,env,auth.user);
  }
  if (path === "/api/leads" && method === "POST") return createLead(request,env);
  if (path === "/api/checkout" && method === "POST") {
    if (!await rateLimit(request,env,"checkout",8,600)) return fail("Muitas tentativas de checkout. Aguarde alguns minutos.",429);
    return createCheckout(request,env);
  }
  if (path === "/api/boost" && method === "POST") {
    const auth = await requireUser(request,env); if (auth.response) return auth.response;
    if (!await rateLimit(request,env,"boost",5,3600)) return fail("Limite de impulsionamentos atingido por enquanto.",429);
    return createBoost(request,env,auth.user);
  }
  if (path === "/api/mp/connect" && method === "GET") return mpOauthStart(request,env);
  if (path === "/api/mp/callback" && method === "GET") return mpOauthCallback(request,env);
  if (path === "/api/webhooks/mercadopago" && method === "POST") return handleWebhook(request,env);
  const orderMatch = path.match(/^\/api\/orders\/([a-f0-9-]+)$/i);
  if (orderMatch && method === "GET") return getOrder(request,env,orderMatch[1]);
  const downloadMatch = path.match(/^\/api\/download\/([a-f0-9-]+)$/i);
  if (downloadMatch && method === "GET") return downloadOrder(request,env,downloadMatch[1]);
  if (path === "/api/dashboard" && method === "GET") {
    const auth = await requireUser(request,env); if (auth.response) return auth.response;
    return dashboard(request,env,auth.user);
  }
  const productMatch = path.match(/^\/api\/products\/([a-f0-9-]+)$/i);
  if (productMatch && method === "PATCH") {
    const auth = await requireUser(request,env); if (auth.response) return auth.response;
    return updateProduct(request,env,auth.user,productMatch[1]);
  }
  const leadMatch = path.match(/^\/api\/leads\/([a-f0-9-]+)$/i);
  if (leadMatch && method === "PATCH") {
    const auth = await requireUser(request,env); if (auth.response) return auth.response;
    return updateLead(request,env,auth.user,leadMatch[1]);
  }
  return fail("Rota não encontrada.",404);
}

export default {
  async fetch(request, env) {
    try {
      const url = new URL(request.url);
      if (url.pathname.startsWith("/api/")) return await apiRouter(request,env);
      if (url.pathname === "/robots.txt") return new Response("User-agent: *\nAllow: /\n", { headers: { "content-type":"text/plain; charset=utf-8" } });
      const assetResponse = await env.ASSETS.fetch(request);
      const headers = new Headers(assetResponse.headers);
      headers.set("x-content-type-options","nosniff");
      headers.set("x-frame-options","DENY");
      headers.set("referrer-policy","strict-origin-when-cross-origin");
      headers.set("permissions-policy","camera=(), microphone=(), geolocation=()");
      headers.set("content-security-policy","default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'");
      return new Response(assetResponse.body,{status:assetResponse.status,statusText:assetResponse.statusText,headers});
    } catch (error) {
      console.error("Vértice request failed", error?.message || error);
      if (new URL(request.url).pathname.startsWith("/api/")) return fail("Ocorreu um erro inesperado. Tente novamente.",500);
      return new Response("Erro interno.", { status:500 });
    }
  }
};
