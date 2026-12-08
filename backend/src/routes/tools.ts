import { Router, Request, Response } from 'express';
import { prisma } from '../lib/prisma';
import { requireAuth } from '../middleware/auth';
import { encrypt, decrypt } from '../config/encryption';
import { ApolloService } from '../services/apollo.service';
import { SmartLeadService } from '../services/smartlead.service';
import { validateToolKey } from '../validators';
import { requireClientOwnership } from '../middleware/ownership';

const router = Router();

/** DEF-017: every :id-keyed route below looked up a ClientToolAccount by id
 * alone, with no check that its client belongs to the caller. This is the
 * shared fix — used wherever a route takes an account id directly. */
async function getOwnedToolAccount(accountId: string, operatorId: string) {
  return prisma.clientToolAccount.findFirst({
    where: { id: accountId, client: { created_by_operator_id: operatorId } },
  });
}

router.get('/', async (_req: Request, res: Response) => {
  try {
    const dbTools = await (prisma as any).tool.findMany({
      orderBy: { name: 'asc' }
    });
    // Map tool_id to id for frontend compatibility
    const tools = dbTools.map((t: any) => ({
      ...t,
      id: t.tool_id
    }));
    res.json({ tools });
  } catch (err) {
    console.error('Fetch tools error', err);
    res.status(500).json({ message: 'Failed to fetch tools from database' });
  }
});

router.use(requireAuth);

router.get('/apollo/status', async (req: Request, res: Response) => {
  const clientAccountId = req.query.clientAccountId as string;
  if (!clientAccountId) {
    res.status(400).json({ success: false, error: 'clientAccountId is required' });
    return;
  }

  try {
    // DEF-017g: validateConnection() resolves this id straight to a real,
    // decrypted Apollo key via the service layer — same unscoped-lookup bug
    // as the mailbox routes below, just one layer deeper.
    const owned = await getOwnedToolAccount(clientAccountId, req.user!.id);
    if (!owned) {
      res.status(404).json({ success: false, error: 'Tool account not found' });
      return;
    }
    const apolloService = new ApolloService();
    const result = await apolloService.validateConnection(clientAccountId);
    res.json(result);
  } catch (error: any) {
    res.json({ success: false, error: error.message || 'Failed to validate Apollo connection' });
  }
});

/**
 * GET /api/tools/apollo/mailboxes?accountId=<clientToolAccount id>
 * Lists the sending mailboxes available on a connected Apollo account, so
 * the user can pick which one campaigns should actually send from —
 * otherwise Apollo silently uses whatever mailbox is set as its own
 * internal default, which may not match the account you connected here.
 */
router.get('/apollo/mailboxes', async (req: Request, res: Response) => {
  const accountId = req.query.accountId as string;
  if (!accountId) {
    res.status(400).json({ success: false, error: 'accountId is required' });
    return;
  }

  try {
    const account = await getOwnedToolAccount(accountId, req.user!.id);
    if (!account) {
      res.status(404).json({ success: false, error: 'Tool account not found' });
      return;
    }

    const apiKey = decrypt(account.api_key_encrypted);
    const apolloService = new ApolloService(apiKey);
    const raw = await apolloService.listMailboxes({});

    const list: any[] = Array.isArray(raw)
      ? raw
      : Array.isArray(raw?.email_accounts)
        ? raw.email_accounts
        : Array.isArray(raw?.emailer_accounts)
          ? raw.emailer_accounts
          : [];

    const mailboxes = list
      .map((m: any) => ({
        id: m.id || m.email_account_id,
        email: m.email || m.address || m.email_address || ''
      }))
      .filter((m: { id: string }) => !!m.id);

    res.json({ success: true, mailboxes });
  } catch (error: any) {
    res.status(500).json({
      success: false,
      error: error.response?.data?.message || error.message || 'Failed to fetch mailboxes'
    });
  }
});

/**
 * GET /api/tools/smartlead/mailboxes?accountId=<clientToolAccount id>
 * Lists the warmed-up sending email accounts available on a connected
 * Smartlead account, so the user can pick which one campaigns actually
 * send from — a Smartlead campaign cannot deliver anything until a real
 * email account is attached to it.
 */
router.get('/smartlead/mailboxes', async (req: Request, res: Response) => {
  const accountId = req.query.accountId as string;
  if (!accountId) {
    res.status(400).json({ success: false, error: 'accountId is required' });
    return;
  }

  try {
    const account = await getOwnedToolAccount(accountId, req.user!.id);
    if (!account) {
      res.status(404).json({ success: false, error: 'Tool account not found' });
      return;
    }

    const apiKey = decrypt(account.api_key_encrypted);
    const smartleadService = new SmartLeadService(apiKey);
    const raw = await smartleadService.getAllEmailAccounts({});

    const list: any[] = Array.isArray(raw) ? raw : Array.isArray(raw?.email_accounts) ? raw.email_accounts : [];

    const mailboxes = list
      .map((m: any) => ({
        id: m.id,
        email: m.from_email || m.email || ''
      }))
      .filter((m: { id: unknown }) => m.id !== undefined && m.id !== null);

    res.json({ success: true, mailboxes });
  } catch (error: any) {
    res.status(500).json({
      success: false,
      error: error.response?.data?.message || error.message || 'Failed to fetch mailboxes'
    });
  }
});

router.get('/accounts/:clientId', requireClientOwnership, async (req: Request, res: Response) => {
  const { clientId } = req.params;
  try {
    const accounts = await prisma.clientToolAccount.findMany({
      where: { client_id: clientId },
      orderBy: { created_at: 'desc' },
      select: {
        id: true,
        client_id: true,
        tool_name: true,
        account_label: true,
        status: true,
        created_by_operator_id: true,
        created_at: true
      }
    });
    res.json({ accounts });
  } catch (err) {
    console.error('List tool accounts error', err);
    res.status(500).json({ message: 'Failed to fetch tool accounts' });
  }
});

router.post('/accounts', async (req: Request, res: Response) => {
  const { clientId, toolName, accountLabel, apiKey } = req.body as {
    clientId: string;
    toolName: string;
    accountLabel: string;
    apiKey: string;
  };

  if (!clientId || !toolName || !accountLabel || !apiKey) {
    res.status(400).json({ message: 'clientId, toolName, accountLabel and apiKey are required' });
    return;
  }

  try {
    // DEF-017e: clientId came from the request body (not a route param), so
    // it never went through requireClientOwnership — any operator could
    // attach a brand-new tool account to any other tenant's client.
    const ownedClient = await prisma.client.findFirst({
      where: { id: clientId, created_by_operator_id: req.user!.id },
      select: { id: true },
    });
    if (!ownedClient) {
      res.status(404).json({ message: 'Client not found' });
      return;
    }

    // Validate key before saving
    try {
      await validateToolKey(toolName, apiKey);
    } catch (valErr: any) {
      res.status(400).json({ success: false, message: valErr.message || 'Invalid API Key' });
      return;
    }

    const encryptedKey = encrypt(apiKey);
    const account = await prisma.clientToolAccount.create({
      data: {
        client_id: clientId,
        tool_name: toolName,
        account_label: accountLabel,
        api_key_encrypted: encryptedKey,
        status: 'connected',
        created_by_operator_id: req.user!.id
      },
      select: {
        id: true,
        client_id: true,
        tool_name: true,
        account_label: true,
        status: true,
        created_by_operator_id: true,
        created_at: true
      }
    });
    res.status(201).json({ account });
  } catch (err) {
    console.error('Create tool account error', err);
    res.status(500).json({ message: 'Failed to create tool account' });
  }
});

router.post('/accounts/:id/test', async (req: Request, res: Response) => {
  const { id } = req.params;
  try {
    const account = await getOwnedToolAccount(id, req.user!.id);

    if (!account) {
      res.status(404).json({ message: 'Tool account not found' });
      return;
    }

    const decryptedKey = decrypt(account.api_key_encrypted);
    
    try {
      await validateToolKey(account.tool_name, decryptedKey);
      
      const updated = await prisma.clientToolAccount.update({
        where: { id },
        data: { status: 'connected' },
        select: {
          id: true,
          client_id: true,
          tool_name: true,
          account_label: true,
          status: true,
          created_by_operator_id: true,
          created_at: true
        }
      });
      
      res.json({ success: true, message: 'Connection successful', account: updated });
    } catch (valErr: any) {
      const errMsg = valErr.message || 'Validation failed';
      const updated = await prisma.clientToolAccount.update({
        where: { id },
        data: { status: 'invalid' },
        select: {
          id: true,
          client_id: true,
          tool_name: true,
          account_label: true,
          status: true,
          created_by_operator_id: true,
          created_at: true
        }
      });
      
      res.status(400).json({ success: false, message: errMsg, account: updated });
    }
  } catch (err) {
    console.error('Test tool account connection error', err);
    res.status(500).json({ message: 'Failed to test connection' });
  }
});

/**
 * PATCH /api/tools/accounts/:id/config
 * Saves per-connection settings (currently just Apollo's chosen sending
 * mailbox) without touching the encrypted API key.
 */
router.patch('/accounts/:id/config', async (req: Request, res: Response) => {
  const { id } = req.params;
  const { config } = req.body as { config: Record<string, unknown> };

  try {
    const owned = await getOwnedToolAccount(id, req.user!.id);
    if (!owned) {
      res.status(404).json({ success: false, message: 'Tool account not found' });
      return;
    }

    const updated = await prisma.clientToolAccount.update({
      where: { id },
      data: { config_json: (config ?? {}) as any },
      select: {
        id: true,
        client_id: true,
        tool_name: true,
        account_label: true,
        status: true,
        config_json: true
      }
    });
    res.json({ success: true, account: updated });
  } catch (err: any) {
    if (err.code === 'P2025') {
      res.status(404).json({ success: false, message: 'Tool account not found' });
      return;
    }
    console.error('Update tool account config error', err);
    res.status(500).json({ success: false, message: 'Failed to update tool account config' });
  }
});

router.delete('/accounts/:id', async (req: Request, res: Response) => {
  const { id } = req.params;
  try {
    const owned = await getOwnedToolAccount(id, req.user!.id);
    if (!owned) {
      res.status(404).json({ message: 'Tool account not found' });
      return;
    }

    await prisma.clientToolAccount.delete({
      where: { id }
    });
    res.status(204).send();
  } catch (err: any) {
    if (err.code === 'P2025') {
       res.status(404).json({ message: 'Tool account not found' });
       return;
    }
    console.error('Delete tool account error', err);
    res.status(500).json({ message: 'Failed to delete tool account' });
  }
});

export default router;

