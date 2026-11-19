import { Router, Request, Response } from 'express';
import { prisma } from '../lib/prisma';
import { generateToken, hashPassword, verifyPassword, requireAuth, rateLimiter, userRateLimiter } from '../middleware/auth';
import { AuthTokenPayload, OperatorRole } from '../types';
import speakeasy from 'speakeasy';
import QRCode from 'qrcode';
import axios from 'axios';
import { UAParser } from 'ua-parser-js';
import crypto from 'crypto';
import { BrevoService } from '../services/brevo.service';

async function createSession(req: Request, operatorId: string) {
  const parser = new UAParser(req.headers['user-agent']);
  const result = parser.getResult();
  const device = `${result.os.name || 'Unknown OS'} · ${result.browser.name || 'Unknown Browser'}`;
  const ip = req.ip || 'unknown';
  
  const expiresAt = new Date();
  expiresAt.setHours(expiresAt.getHours() + 12); // match JWT expiry

  const session = await prisma.session.create({
    data: {
      operator_id: operatorId,
      device_info: device,
      ip_address: ip,
      location: 'Unknown', // GeoIP can be added later
      expires_at: expiresAt
    }
  });

  return session.id;
}

async function sendVerificationEmail(email: string, name: string, token: string) {
  const apiKey = process.env.BREVO_API_KEY;
  if (!apiKey) {
    console.warn("[Brevo] BREVO_API_KEY is not defined, skipping verification email send.");
    return;
  }
  const brevo = new BrevoService(apiKey);
  const frontendUrl = process.env.RENDER === 'true' || process.env.NODE_ENV === 'production' 
    ? (process.env.FRONTEND_URL || 'https://qhord-frontend.vercel.app') 
    : 'http://localhost:3000';
  const verifyLink = `${frontendUrl}/verify-email?token=${token}`;
  
  const htmlContent = `
    <html>
      <body style="font-family: sans-serif; padding: 20px; max-width: 600px; color: #1a1510;">
        <h2 style="color: #D4AF37;">Welcome to Qhord, ${name}!</h2>
        <p>Thank you for registering. Please verify your email address to activate your account and start building campaigns.</p>
        <div style="margin: 24px 0;">
          <a href="${verifyLink}" style="background-color: #1a1510; color: #ffffff; padding: 12px 24px; border-radius: 8px; text-decoration: none; font-weight: bold; display: inline-block;">Verify Email Address</a>
        </div>
        <p style="font-size: 12px; color: #1a1510/50;">If you did not request this verification, please ignore this email.</p>
      </body>
    </html>
  `;

  try {
    await brevo.sendTransactional({
      to: [{ email, name }],
      subject: 'Verify your email address - Qhord',
      htmlContent
    });
    console.log(`[Brevo] Verification email successfully sent to ${email}`);
  } catch (err: any) {
    console.error(`[Brevo] Failed to send verification email to ${email}:`, err?.response?.data || err.message);
  }
}

const router = Router();

const defaultNotifications = [
  { id: 'replies', label: 'New replies', email: true, slack: true, inapp: true },
  { id: 'meeting', label: 'Meeting booked', email: true, slack: true, inapp: true },
  { id: 'errors', label: 'Campaign errors', email: true, slack: true, inapp: true },
];

router.post('/register', rateLimiter(15 * 60 * 1000, 30), async (req: Request, res: Response) => {
  const { email, password, name, role } = req.body as {
    email: string;
    password: string;
    name: string;
    role?: string;
  };

  if (!email || !password || !name) {
    res.status(400).json({ message: 'email, password and name are required' });
    return;
  }

  try {
    const existing = await prisma.operator.findUnique({
      where: { email },
    });

    if (existing) {
      res.status(409).json({ message: 'Operator with this email already exists' });
      return;
    }

    const passwordHash = await hashPassword(password);
    const verificationToken = crypto.randomBytes(32).toString('hex');
    const userRole = role === 'admin' ? 'admin' : 'operator';

    const operator = await prisma.operator.create({
      data: {
        email,
        password_hash: passwordHash,
        name,
        role: userRole,
        email_verified: false,
        verification_token: verificationToken,
        settings: {
          create: {
            notifications: defaultNotifications,
          },
        },
        workspace: {
          create: {
            name: `${name}'s Workspace`,
            domain: 'company.com',
          },
        },
      },
    });

    const verifyLink = `${process.env.FRONTEND_URL || 'http://localhost:3000'}/verify-email?token=${verificationToken}`;
    console.log(`\n--------------------------------------------`);
    console.log(`NEW REGISTERED OPERATOR: ${email}`);
    console.log(`MOCK VERIFICATION LINK: ${verifyLink}`);
    console.log(`--------------------------------------------\n`);

    await sendVerificationEmail(email, name, verificationToken);

    res.status(201).json({ 
      message: 'Registration successful. Please verify your email before logging in.',
      emailUnverified: true,
      email: operator.email 
    });
  } catch (err) {
    console.error('Register error', err);
    res.status(500).json({ message: 'Failed to register operator' });
  }
});

router.post('/login', rateLimiter(15 * 60 * 1000, 30), async (req: Request, res: Response) => {
  const { email, password } = req.body as { email: string; password: string };

  if (!email || !password) {
    res.status(400).json({ message: 'email and password are required' });
    return;
  }

  try {
    const operator = await prisma.operator.findUnique({
      where: { email },
      include: { settings: true },
    });

    if (!operator) {
      res.status(401).json({ message: 'Invalid credentials' });
      return;
    }

    const valid = await verifyPassword(password, operator.password_hash);
    if (!valid) {
      res.status(401).json({ message: 'Invalid credentials' });
      return;
    }

    if (!operator.email_verified) {
      res.status(403).json({ 
        message: 'Your email address is not verified. Please verify your email before logging in.',
        emailUnverified: true,
        email: operator.email
      });
      return;
    }

    if (operator.settings?.two_factor_enabled) {
      res.json({ mfaRequired: true, userId: operator.id });
      return;
    }

    const sessionId = await createSession(req, operator.id);
    const payload: AuthTokenPayload = {
      id: operator.id,
      email: operator.email,
      role: operator.role as OperatorRole,
      sessionId
    };
    const token = generateToken(payload);

    res.json({ token, operator: payload });
  } catch (err) {
    console.error('Login error', err);
    res.status(500).json({ message: 'Failed to login' });
  }
});

router.get('/me', requireAuth, async (req: Request, res: Response) => {
  if (!req.user) {
    res.status(401).json({ message: 'Not authenticated' });
    return;
  }

  try {
    const operator = await prisma.operator.findUnique({
      where: { id: req.user.id },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        created_at: true,
      },
    });

    if (!operator) {
      res.status(404).json({ message: 'Operator not found' });
      return;
    }
    res.json({ operator });
  } catch (err) {
    console.error('Me error', err);
    res.status(500).json({ message: 'Failed to fetch operator' });
  }
});

router.put('/profile', requireAuth, async (req: Request, res: Response) => {
  if (!req.user) {
    res.status(401).json({ message: 'Not authenticated' });
    return;
  }

  const { name, email } = req.body as { name?: string; email?: string };

  try {
    const trimmedName = name !== undefined ? String(name).trim() : undefined;
    if (trimmedName !== undefined && !trimmedName) {
      res.status(400).json({ message: 'Name cannot be empty' });
      return;
    }

    const updateData: Record<string, string> = {};
    if (trimmedName !== undefined) updateData.name = trimmedName;
    if (email !== undefined) updateData.email = String(email).trim();

    const operator = await prisma.operator.update({
      where: { id: req.user.id },
      data: updateData,
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        created_at: true,
      },
    });

    res.json({ message: 'Profile updated successfully', operator });
  } catch (err) {
    console.error('Update profile error', err);
    res.status(500).json({ message: 'Failed to update operator profile' });
  }
});

router.put('/change-password', requireAuth, async (req: Request, res: Response) => {
  if (!req.user) {
    res.status(401).json({ message: 'Not authenticated' });
    return;
  }

  const { currentPassword, newPassword } = req.body;

  if (!currentPassword || !newPassword) {
    res.status(400).json({ message: 'currentPassword and newPassword are required' });
    return;
  }

  try {
    const operator = await prisma.operator.findUnique({
      where: { id: req.user.id },
    });

    if (!operator) {
      res.status(404).json({ message: 'Operator not found' });
      return;
    }

    const valid = await verifyPassword(currentPassword, operator.password_hash);
    if (!valid) {
      res.status(401).json({ message: 'Current password is incorrect' });
      return;
    }

    const passwordHash = await hashPassword(newPassword);
    await prisma.operator.update({
      where: { id: req.user.id },
      data: { password_hash: passwordHash },
    });

    res.json({ message: 'Password changed successfully' });
  } catch (err) {
    console.error('Change password error', err);
    res.status(500).json({ message: 'Failed to change password' });
  }
});

router.post('/2fa/setup', requireAuth, async (req: Request, res: Response) => {
  if (!req.user) {
    res.status(401).json({ message: 'Not authenticated' });
    return;
  }

  try {
    const secret = speakeasy.generateSecret({
      name: req.user.email,
      issuer: 'Qhord',
      length: 20,
    });

    await prisma.operator.update({
      where: { id: req.user.id },
      data: { two_factor_secret: secret.base32 },
    });

    const otpauthUrl =
      secret.otpauth_url ||
      speakeasy.otpauthURL({
        secret: secret.base32,
        label: req.user.email,
        issuer: 'Qhord',
        encoding: 'base32',
      });

    const qrCodeUrl = await QRCode.toDataURL(otpauthUrl);

    res.json({
      qrCodeUrl,
      secret: secret.base32,
    });
  } catch (err) {
    console.error('2FA setup error', err);
    res.status(500).json({ message: 'Failed to setup 2FA' });
  }
});

router.post('/2fa/verify', requireAuth, async (req: Request, res: Response) => {
  if (!req.user) {
    res.status(401).json({ message: 'Not authenticated' });
    return;
  }

  const rawToken = req.body?.token;
  const token = String(rawToken || '').replace(/\s/g, '').trim();

  if (!token || token.length !== 6) {
    res.status(400).json({ message: 'Enter the 6-digit code from your authenticator app' });
    return;
  }

  try {
    const operator = await prisma.operator.findUnique({
      where: { id: req.user.id },
    });

    if (!operator?.two_factor_secret) {
      res.status(400).json({ message: '2FA not set up — toggle 2FA on again to get a new QR code' });
      return;
    }

    const verified = speakeasy.totp.verify({
      secret: operator.two_factor_secret,
      encoding: 'base32',
      token,
      window: 2,
    });

    if (verified) {
      await prisma.operatorSettings.upsert({
        where: { operator_id: req.user.id },
        create: {
          operator_id: req.user.id,
          two_factor_enabled: true,
        },
        update: { two_factor_enabled: true },
      });

      res.json({ message: '2FA verified and enabled successfully' });
    } else {
      res.status(400).json({ message: 'Invalid 2FA token' });
    }
  } catch (err) {
    console.error('2FA verify error', err);
    res.status(500).json({ message: 'Failed to verify 2FA' });
  }
});

router.post(
  '/2fa/login-verify',
  rateLimiter(15 * 60 * 1000, 10),
  userRateLimiter(15 * 60 * 1000, 10, (req) => req.body?.userId),
  async (req: Request, res: Response) => {
  const { userId } = req.body;
  const token = String(req.body?.token || '').replace(/\s/g, '').trim();

  if (!userId || !token) {
    res.status(400).json({ message: 'userId and token are required' });
    return;
  }

  try {
    const operator = await prisma.operator.findUnique({
      where: { id: userId },
    });

    if (!operator?.two_factor_secret) {
      res.status(400).json({ message: '2FA not set up' });
      return;
    }

    const verified = speakeasy.totp.verify({
      secret: operator.two_factor_secret,
      encoding: 'base32',
      token,
      window: 2,
    });

    if (verified) {
      const sessionId = await createSession(req, operator.id);
      const payload: AuthTokenPayload = {
        id: operator.id,
        email: operator.email,
        role: operator.role as OperatorRole,
        sessionId
      };
      const authToken = generateToken(payload);

      res.json({ token: authToken, operator: payload });
    } else {
      res.status(401).json({ message: 'Invalid 2FA token' });
    }
  } catch (err) {
    console.error('2FA login verify error', err);
    res.status(500).json({ message: 'Failed to verify 2FA' });
  }
});

// DEF-002: this used to gate the mock page on !clientId alone — meaning a
// production deploy that simply forgot to set GOOGLE_CLIENT_ID would fail
// OPEN into the mock consent page instead of failing closed. Mock auth now
// requires an explicit, deliberate opt-in on top of that, never GOOGLE_CLIENT_ID's
// absence alone.
const mockAuthEnabled = process.env.NODE_ENV === 'development' && process.env.ENABLE_MOCK_AUTH === 'true';

router.get('/google', (req: Request, res: Response) => {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  let backendBase = process.env.BACKEND_URL || `${req.protocol}://${req.get('host')}`;
  if (!backendBase.includes('localhost') && backendBase.startsWith('http:')) {
    backendBase = backendBase.replace('http:', 'https:');
  }
  const redirectUri = `${backendBase}/api/auth/google/callback`;
  console.log(`[Google OAuth] Redirect URI sent to Google: ${redirectUri}`);

  if (!clientId && !mockAuthEnabled) {
    res.status(503).json({ message: 'Google sign-in is not configured on this server' });
    return;
  }

  if (!clientId && mockAuthEnabled) {
    // Render the simulated developer OAuth consent page
    res.send(`
<!DOCTYPE html>
<html>
<head>
  <title>Simulated Google OAuth2 Consent - Qhord</title>
  <style>
    body {
      background-color: #fdfbf7;
      color: #1a1510;
      font-family: system-ui, -apple-system, sans-serif;
      display: flex;
      align-items: center;
      justify-content: center;
      height: 100vh;
      margin: 0;
    }
    .card {
      background: white;
      border: 1px solid rgba(26, 21, 16, 0.1);
      border-radius: 24px;
      padding: 40px;
      max-width: 400px;
      width: 100%;
      box-shadow: 0 20px 40px -10px rgba(45,36,28,0.08);
      text-align: center;
    }
    .logo {
      font-size: 24px;
      font-weight: 800;
      letter-spacing: -0.05em;
      margin-bottom: 24px;
    }
    .btn {
      display: block;
      width: 100%;
      padding: 14px;
      background: #1a1510;
      color: white;
      border: none;
      border-radius: 12px;
      font-weight: 700;
      font-size: 14px;
      margin-bottom: 12px;
      cursor: pointer;
      text-decoration: none;
    }
    .btn-secondary {
      background: #f7f8f9;
      color: #1a1510;
      border: 1px solid rgba(26, 21, 16, 0.1);
    }
    .warning {
      font-size: 11px;
      color: #c2410c;
      background: #fff7ed;
      border: 1px solid #ffedd5;
      padding: 10px;
      border-radius: 8px;
      margin-bottom: 24px;
    }
  </style>
</head>
<body>
  <div class="card">
    <div class="logo">Qhord <span style="color:#D4AF37;font-style:italic;font-weight:300">SSO</span></div>
    <div class="warning">
      <strong>Developer Mode:</strong> Google client credentials (<code>GOOGLE_CLIENT_ID</code>) are not configured. Running simulated OAuth2 flow.
    </div>
    <p style="font-size: 14px; color: rgba(26,21,16,0.6); margin-bottom: 24px;">
      Choose a simulated account profile to authenticate via Google:
    </p>
    <a href="/api/auth/google/callback?code=mock_code_demo" class="btn">Demo Operator (demo@example.com)</a>
    <a href="/api/auth/google/callback?code=mock_code_new" class="btn btn-secondary">Create New Operator Profile</a>
  </div>
</body>
</html>
    `);
    return;
  }
  
  // Real Google OAuth redirect URL
  const googleAuthUrl = `https://accounts.google.com/o/oauth2/v2/auth?client_id=${clientId}&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=code&scope=email%20profile`;
  res.redirect(googleAuthUrl);
});

router.get('/google/callback', async (req: Request, res: Response) => {
  const { code } = req.query;
  const host = req.get('host') || '';
  
  let frontendUrl = process.env.FRONTEND_URL;
  if (host.includes('localhost') || host.includes('127.0.0.1')) {
    frontendUrl = 'http://localhost:3000';
  }
  if (!frontendUrl) {
    frontendUrl = 'https://qhord-frontend.vercel.app';
  }

  let backendBase = process.env.BACKEND_URL || `${req.protocol}://${req.get('host')}`;
  if (!backendBase.includes('localhost') && backendBase.startsWith('http:')) {
    backendBase = backendBase.replace('http:', 'https:');
  }

  if (!code) {
    res.redirect(`${frontendUrl}/login?error=oauth_no_code`);
    return;
  }

  try {
    let email = '';
    let name = '';

    if (code === 'mock_code_demo' && mockAuthEnabled) {
      email = 'demo@example.com';
      name = 'Demo Operator';
    } else if (code === 'mock_code_new' && mockAuthEnabled) {
      const rand = Math.floor(1000 + Math.random() * 9000);
      email = `google.user.${rand}@example.com`;
      name = `Google User ${rand}`;
    } else {
      // Real Google OAuth callback token exchange
      const clientId = process.env.GOOGLE_CLIENT_ID;
      const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
      const redirectUri = `${backendBase}/api/auth/google/callback`;
      
      const tokenRes = await axios.post('https://oauth2.googleapis.com/token', {
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code'
      });
      
      const { access_token } = tokenRes.data;
      const profileRes = await axios.get('https://www.googleapis.com/oauth2/v2/userinfo', {
        headers: { Authorization: `Bearer ${access_token}` }
      });
      
      email = profileRes.data.email;
      name = profileRes.data.name || profileRes.data.given_name || 'Google User';
    }
    
    // Upsert operator by email
    const operator = await prisma.operator.upsert({
      where: { email },
      update: { name, email_verified: true },
      create: {
        email,
        name,
        password_hash: await hashPassword(Math.random().toString(36).slice(-10)),
        role: 'operator',
        email_verified: true,
        settings: {
          create: {
            notifications: defaultNotifications
          }
        },
        workspace: {
          create: {
            name: `${name}'s Workspace`,
            domain: email.split('@')[1] || 'company.com'
          }
        }
      }
    });
    
    const sessionId = await createSession(req, operator.id);
    const payload: AuthTokenPayload = {
      id: operator.id,
      email: operator.email,
      role: operator.role as OperatorRole,
      sessionId
    };
    
    const token = generateToken(payload);
    
    // Redirect back to frontend login endpoint with token
    res.redirect(`${frontendUrl}/login?token=${token}`);
    
  } catch (error: any) {
    console.error('Google OAuth callback error:', error);
    let errorMessage = 'unknown_error';
    if (axios.isAxiosError(error)) {
      errorMessage = error.response?.data?.error_description || error.response?.data?.error || error.message;
    } else if (error instanceof Error) {
      errorMessage = error.message;
    }
    res.redirect(`${frontendUrl}/login?error=oauth_callback_failed&message=${encodeURIComponent(errorMessage)}`);
  }
});

router.get('/verify-email', async (req: Request, res: Response) => {
  const { token } = req.query as { token?: string };
  if (!token) {
    res.status(400).json({ success: false, message: 'Verification token is required.' });
    return;
  }

  try {
    const operator = await prisma.operator.findFirst({
      where: { verification_token: token }
    });

    if (!operator) {
      res.status(404).json({ success: false, message: 'Invalid or expired verification token.' });
      return;
    }

    await prisma.operator.update({
      where: { id: operator.id },
      data: {
        email_verified: true,
        verification_token: null
      }
    });

    res.json({ success: true, message: 'Email verified successfully! You can now log in.' });
  } catch (err) {
    console.error('Verify email error', err);
    res.status(500).json({ success: false, message: 'Failed to verify email.' });
  }
});

router.post('/resend-verification', rateLimiter(5 * 60 * 1000, 3), async (req: Request, res: Response) => {
  const { email } = req.body as { email?: string };
  if (!email) {
    res.status(400).json({ message: 'Email is required' });
    return;
  }

  try {
    const operator = await prisma.operator.findUnique({
      where: { email }
    });

    if (!operator) {
      res.json({ message: 'If this email is registered, a verification link has been sent.' });
      return;
    }

    if (operator.email_verified) {
      res.status(400).json({ message: 'This email is already verified.' });
      return;
    }

    const verificationToken = crypto.randomBytes(32).toString('hex');
    await prisma.operator.update({
      where: { id: operator.id },
      data: { verification_token: verificationToken }
    });

    const frontendUrl = process.env.RENDER === 'true' || process.env.NODE_ENV === 'production' 
      ? (process.env.FRONTEND_URL || 'https://qhord-frontend.vercel.app') 
      : 'http://localhost:3000';
    const verifyLink = `${frontendUrl}/verify-email?token=${verificationToken}`;
    console.log(`\n--------------------------------------------`);
    console.log(`RESENT VERIFICATION TOKEN FOR: ${email}`);
    console.log(`MOCK VERIFICATION LINK: ${verifyLink}`);
    console.log(`--------------------------------------------\n`);

    await sendVerificationEmail(email, operator.name, verificationToken);

    res.json({ message: 'Verification email sent. Please check your inbox.' });
  } catch (err) {
    console.error('Resend verification error', err);
    res.status(500).json({ message: 'Failed to resend verification email' });
  }
});

// --- SESSION ENDPOINTS ---

router.get('/sessions', requireAuth, async (req: Request, res: Response) => {
  if (!req.user) {
    res.status(401).json({ message: 'Not authenticated' });
    return;
  }

  try {
    const sessions = await prisma.session.findMany({
      where: {
        operator_id: req.user.id,
        is_revoked: false,
        OR: [
          { expires_at: null },
          { expires_at: { gt: new Date() } }
        ]
      },
      orderBy: { last_active_at: 'desc' }
    });

    const formattedSessions = sessions.map(s => ({
      id: s.id,
      deviceInfo: s.device_info,
      ipAddress: s.ip_address,
      location: s.location,
      createdAt: s.created_at,
      lastActiveAt: s.last_active_at,
      isCurrent: s.id === req.user?.sessionId
    }));

    res.json({ sessions: formattedSessions });
  } catch (err) {
    console.error('Fetch sessions error', err);
    res.status(500).json({ message: 'Failed to fetch sessions' });
  }
});

router.post('/sessions/:id/revoke', requireAuth, async (req: Request, res: Response) => {
  if (!req.user) {
    res.status(401).json({ message: 'Not authenticated' });
    return;
  }

  const { id } = req.params;

  if (id === req.user.sessionId) {
    res.status(400).json({ message: 'Cannot revoke current session. Please use logout instead.' });
    return;
  }

  try {
    const session = await prisma.session.findUnique({
      where: { id }
    });

    if (!session || session.operator_id !== req.user.id) {
      res.status(404).json({ message: 'Session not found' });
      return;
    }

    await prisma.session.update({
      where: { id },
      data: { is_revoked: true, revoked_at: new Date() }
    });

    res.json({ message: 'Session revoked successfully' });
  } catch (err) {
    console.error('Revoke session error', err);
    res.status(500).json({ message: 'Failed to revoke session' });
  }
});

router.post('/sessions/revoke-all', requireAuth, async (req: Request, res: Response) => {
  if (!req.user || !req.user.sessionId) {
    res.status(401).json({ message: 'Not authenticated' });
    return;
  }

  try {
    await prisma.session.updateMany({
      where: {
        operator_id: req.user.id,
        id: { not: req.user.sessionId },
        is_revoked: false
      },
      data: { is_revoked: true, revoked_at: new Date() }
    });

    res.json({ message: 'All other sessions revoked successfully' });
  } catch (err) {
    console.error('Revoke all sessions error', err);
    res.status(500).json({ message: 'Failed to revoke sessions' });
  }
});

router.post('/logout', requireAuth, async (req: Request, res: Response) => {
  if (!req.user || !req.user.sessionId) {
    res.status(401).json({ message: 'Not authenticated' });
    return;
  }

  try {
    await prisma.session.update({
      where: { id: req.user.sessionId },
      data: { is_revoked: true, revoked_at: new Date() }
    });

    res.json({ message: 'Logged out successfully' });
  } catch (err) {
    console.error('Logout error', err);
    res.status(500).json({ message: 'Failed to logout' });
  }
});

export default router;
