import express from 'express';
import axios from 'axios';
import cors from 'cors';
import dotenv from 'dotenv';
import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { z } from 'zod';

dotenv.config();

const app = express();
const prisma = new PrismaClient();
const PORT = process.env.PORT || 4000;
const SECRET_KEY = process.env.JWT_SECRET || 'secret';

app.use(cors());
app.use(express.json());

// Logging Middleware
app.use((req, res, next) => {
    const timestamp = new Date().toISOString();
    console.log(`[${timestamp}] ${req.method} ${req.path}`);
    next();
});

// Auth Routes
const registerSchema = z.object({
    name: z.string(),
    email: z.string().email(),
    password: z.string().min(6),
    pin: z.string().length(4).regex(/^\d+$/),
});

app.post('/auth/register', async (req, res) => {
    try {
        const { name, email, password, pin } = registerSchema.parse(req.body);
        console.log(`[Auth] Attempting registration for: ${email}`);

        const existingUser = await prisma.user.findUnique({ where: { email } });
        if (existingUser) {
            console.warn(`[Auth] Registration failed: User already exists (${email})`);
            res.status(400).json({ message: 'User already exists' });
            return;
        }

        const hashedPassword = await bcrypt.hash(password, 10);
        const hashedPin = await bcrypt.hash(pin, 10);
        const user = await prisma.user.create({
            data: { name, email, password: hashedPassword, pin: hashedPin },
        });

        console.log(`[Auth] Registration successful: ${user.email} (ID: ${user.id})`);
        const token = jwt.sign({ userId: user.id }, SECRET_KEY, { expiresIn: '1h' });
        res.json({ token, user: { id: user.id, name: user.name, email: user.email, balance: user.balance, hasPin: true } });
    } catch (error) {
        console.error(`[Auth] Registration error:`, error);
        res.status(400).json({ error: 'Registration failed' });
    }
});

app.post('/auth/login', async (req, res) => {
    try {
        const { email, password } = req.body;
        console.log(`[Auth] Login attempt for: ${email}`);

        const user = await prisma.user.findUnique({ where: { email } });
        if (!user || !(await bcrypt.compare(password, user.password))) {
            console.warn(`[Auth] Login failed: Invalid credentials for ${email}`);
            res.status(401).json({ message: 'Invalid credentials' });
            return;
        }

        console.log(`[Auth] Login successful: ${user.email} (ID: ${user.id})`);
        const token = jwt.sign({ userId: user.id }, SECRET_KEY, { expiresIn: '1h' });
        res.json({ token, user: { id: user.id, name: user.name, email: user.email, balance: user.balance, hasPin: !!user.pin } });
    } catch (error) {
        console.error(`[Auth] Login error:`, error);
        res.status(500).json({ error: 'Login failed' });
    }
});

// Middleware
const authenticate = (req: any, res: any, next: any) => {
    const token = req.headers.authorization?.split(' ')[1];
    if (!token) return res.status(401).json({ message: 'Unauthorized' });

    jwt.verify(token, SECRET_KEY, (err: any, decoded: any) => {
        if (err) return res.status(401).json({ message: 'Invalid token' });
        req.userId = decoded.userId;
        next();
    });
};

// Transfer Route
app.post('/transfer', authenticate, async (req: any, res: any) => {
    const { recipientEmail, amount, pin, remark } = req.body;
    const senderId = req.userId;
    const transferAmount = parseFloat(amount);

    console.log(`[Transfer] Request: User ${senderId} -> ${recipientEmail} Amount: ${transferAmount}`);

    if (transferAmount <= 0) {
        return res.status(400).json({ message: 'Invalid amount' });
    }

    try {
        const user = await prisma.user.findUnique({ where: { id: senderId } });
        if (user?.pin) {
            if (!pin || !(await bcrypt.compare(pin, user.pin))) {
                return res.status(401).json({ message: 'Invalid or missing transaction PIN' });
            }
        }

        await prisma.$transaction(async (tx) => {
            const sender = await tx.user.findUnique({ where: { id: senderId } });
            if (!sender || parseFloat(sender.balance.toString()) < transferAmount) {
                console.warn(`[Transfer] Failed: Insufficient funds (User ${senderId})`);
                throw new Error('Insufficient funds');
            }

            const recipient = await tx.user.findUnique({ where: { email: recipientEmail } });
            if (!recipient) {
                console.warn(`[Transfer] Failed: Recipient not found (${recipientEmail})`);
                throw new Error('Recipient not found');
            }

            if (recipient.id === senderId) {
                console.warn(`[Transfer] Failed: Self-transfer attempt (User ${senderId})`);
                throw new Error('You cannot send money to yourself');
            }

            await tx.user.update({
                where: { id: senderId },
                data: { balance: { decrement: transferAmount } },
            });

            await tx.user.update({
                where: { id: recipient.id },
                data: { balance: { increment: transferAmount } },
            });

            await tx.transaction.create({
                data: {
                    amount: transferAmount,
                    senderId,
                    receiverId: recipient.id,
                    reference: `TRX-${Date.now()}`,
                    status: 'success',
                    remark: remark || null,
                } as any,
            });
        });

        // Notifications
        await prisma.notification.create({
            data: {
                userId: senderId,
                type: 'debit',
                message: `You sent $${transferAmount.toFixed(2)} to ${recipientEmail}`
            }
        });

        const recipient = await prisma.user.findUnique({ where: { email: recipientEmail } });
        if (recipient) {
            const sender = await prisma.user.findUnique({ where: { id: senderId } });
            await prisma.notification.create({
                data: {
                    userId: recipient.id,
                    type: 'credit',
                    message: `You received $${transferAmount.toFixed(2)} from ${sender?.email}`
                }
            });
        }

        console.log(`[Transfer] Success: User ${senderId} sent ${transferAmount} to ${recipientEmail}`);
        res.json({ message: 'Transfer successful' });
    } catch (error: any) {
        console.error(`[Transfer] Error:`, error.message);
        res.status(400).json({ message: error.message });
    }
});

// Deposit Route
app.post('/deposit', authenticate, async (req: any, res: any) => {
    const { amount } = req.body;
    const userId = req.userId;
    const depositAmount = parseFloat(amount);

    console.log(`[Deposit] Request: User ${userId} Amount: ${depositAmount}`);

    if (depositAmount <= 0) {
        return res.status(400).json({ message: 'Invalid amount' });
    }

    try {
        await prisma.user.update({
            where: { id: userId },
            data: { balance: { increment: depositAmount } },
        });

        await prisma.notification.create({
            data: {
                userId: userId,
                type: 'credit',
                message: `Your deposit of $${depositAmount.toFixed(2)} was successful`
            }
        });

        console.log(`[Deposit] Success: User ${userId} deposited ${depositAmount}`);
        res.json({ message: 'Deposit successful' });
    } catch (error: any) {
        console.error(`[Deposit] Error:`, error);
        res.status(500).json({ message: 'Deposit failed' });
    }
});

// Withdraw Route
app.post('/withdraw', authenticate, async (req: any, res: any) => {
    const { amount, pin } = req.body;
    const userId = req.userId;
    const withdrawAmount = parseFloat(amount);

    console.log(`[Withdraw] Request: User ${userId} Amount: ${withdrawAmount}`);

    if (withdrawAmount <= 0) {
        return res.status(400).json({ message: 'Invalid amount' });
    }

    try {
        const user = await prisma.user.findUnique({ where: { id: userId } });
        if (user?.pin) {
            if (!pin || !(await bcrypt.compare(pin, user.pin))) {
                return res.status(401).json({ message: 'Invalid or missing transaction PIN' });
            }
        }

        if (!user || parseFloat(user.balance.toString()) < withdrawAmount) {
            console.warn(`[Withdraw] Failed: Insufficient funds (User ${userId})`);
            return res.status(400).json({ message: 'Insufficient funds' });
        }

        await prisma.user.update({
            where: { id: userId },
            data: { balance: { decrement: withdrawAmount } },
        });

        await prisma.notification.create({
            data: {
                userId: userId,
                type: 'debit',
                message: `Your withdrawal of $${withdrawAmount.toFixed(2)} was successful`
            }
        });

        console.log(`[Withdraw] Success: User ${userId} withdrew ${withdrawAmount}`);
        res.json({ message: 'Withdrawal successful' });
    } catch (error: any) {
        console.error(`[Withdraw] Error:`, error);
        res.status(500).json({ message: 'Withdrawal failed' });
    }
});

app.get('/user/balance', authenticate, async (req: any, res: any) => {
    // Basic route, maybe just log method/path in middleware for this to avoid noise
    const user = await prisma.user.findUnique({ where: { id: req.userId } });
    res.json({ id: user?.id, balance: user?.balance, email: user?.email, name: user?.name, hasPin: !!user?.pin });
});

app.get('/transactions', authenticate, async (req: any, res: any) => {
    try {
        console.log(`[History] Fetching transactions for User ${req.userId}`);
        const transactions = await prisma.transaction.findMany({
            where: {
                OR: [
                    { senderId: req.userId },
                    { receiverId: req.userId }
                ]
            },
            include: {
                sender: { select: { name: true, email: true } },
                receiver: { select: { name: true, email: true } }
            },
            orderBy: { createdAt: 'desc' }
        });
        res.json(transactions);
    } catch (error) {
        console.error(`[History] Error fetching transactions:`, error);
        res.status(500).json({ message: 'Failed to fetch transactions' });
    }
});

app.get('/transactions/:id', authenticate, async (req: any, res: any) => {
    const { id } = req.params;
    console.log(`[History] Fetching detail for Transaction ${id} (User ${req.userId})`);
    try {
        if (isNaN(parseInt(id))) {
            return res.status(400).json({ message: 'Invalid transaction ID' });
        }

        const transaction = await prisma.transaction.findUnique({
            where: { id: parseInt(id) },
            include: {
                sender: { select: { id: true, name: true, email: true } },
                receiver: { select: { id: true, name: true, email: true } }
            },
        });

        if (!transaction) {
            console.warn(`[History] Transaction ${id} not found`);
            return res.status(404).json({ message: 'Transaction not found' });
        }

        // Security check: user must be sender or receiver
        if (transaction.senderId !== req.userId && transaction.receiverId !== req.userId) {
            console.warn(`[History] Unauthorized access attempt: User ${req.userId} -> Tx ${id}`);
            return res.status(403).json({ message: 'Unauthorized access to transaction details' });
        }

        res.json(transaction);
    } catch (error) {
        console.error(`[History] Error fetching transaction detail:`, error);
        res.status(500).json({ message: 'Failed to fetch transaction details' });
    }
});

// Paystack Routes
app.post('/paystack/initialize', authenticate, async (req: any, res: any) => {
    const { amount, email } = req.body;
    console.log(`[Paystack] Initializing payment for ${email}, Amount: ${amount}`);

    try {
        const response = await axios.post('https://api.paystack.co/transaction/initialize', {
            email,
            amount: parseFloat(amount) * 100, // Paystack expects amount in kobo
            callback_url: `http://localhost:3000/payment/verify` // Redirect back to our frontend verify page
        }, {
            headers: {
                Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}`,
                'Content-Type': 'application/json'
            }
        });

        console.log(`[Paystack] Initialization successful: ${response.data.data.authorization_url}`);
        res.json({ authorization_url: response.data.data.authorization_url });
    } catch (error: any) {
        console.error('Paystack Init Error:', error.response?.data || error.message);
        res.status(500).json({ message: 'Payment initialization failed' });
    }
});

app.get('/paystack/verify/:reference', authenticate, async (req: any, res: any) => {
    const { reference } = req.params;
    const userId = req.userId;
    console.log(`[Paystack] Verifying reference: ${reference} for User ${userId}`);

    try {
        const response = await axios.get(`https://api.paystack.co/transaction/verify/${reference}`, {
            headers: {
                Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}`
            }
        });

        const data = response.data.data;

        if (data.status === 'success') {
            // Verify if this transaction has already been processed using reference check in DB
            // For now, we'll check if a transaction with this reference exists
            const existingTx = await prisma.transaction.findUnique({
                where: { reference }
            });

            if (existingTx) {
                console.warn(`[Paystack] Duplicate verification attempt for ${reference}`);
                return res.json({ message: 'Transaction already processed', balance: (await prisma.user.findUnique({ where: { id: userId } }))?.balance });
            }

            const amountInNaira = data.amount / 100;

            await prisma.$transaction(async (tx) => {
                await tx.user.update({
                    where: { id: userId },
                    data: { balance: { increment: amountInNaira } }
                });

                await tx.transaction.create({
                    data: {
                        amount: amountInNaira,
                        reference: reference, // Use Paystack reference
                        status: 'success',
                        receiverId: userId, // It's a deposit, so receiver is self. senderId null implies external/deposit
                    }
                });
            });

            console.log(`[Paystack] Verification successful. User ${userId} credited ${amountInNaira}`);
            await prisma.notification.create({
                data: {
                    userId: userId,
                    type: 'credit',
                    message: `Deposit of $${amountInNaira.toFixed(2)} via Paystack confirmed`
                }
            });
            const updatedUser = await prisma.user.findUnique({ where: { id: userId } });
            res.json({ message: 'Payment verified', balance: updatedUser?.balance });
        } else {
            console.warn(`[Paystack] Verification returned failure status for ${reference}`);
            res.status(400).json({ message: 'Payment failed' });
        }

    } catch (error: any) {
        console.error('Paystack Verify Error:', error.response?.data || error.message);
        res.status(500).json({ message: 'Verification failed' });
    }
});

app.get('/paystack/banks', authenticate, async (req: any, res: any) => {
    try {
        const response = await axios.get('https://api.paystack.co/bank?currency=NGN', {
            headers: { Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}` }
        });
        res.json(response.data.data);
    } catch (error: any) {
        console.error('[Paystack] Fetch Banks Error:', error.message);
        res.status(500).json({ message: 'Failed to fetch banks' });
    }
});

app.post('/paystack/resolve', authenticate, async (req: any, res: any) => {
    const { accountNumber, bankCode } = req.body;
    try {
        console.log(`[Paystack] Resolving account: ${accountNumber} (Bank: ${bankCode})`);
        const response = await axios.get(`https://api.paystack.co/bank/resolve?account_number=${accountNumber}&bank_code=${bankCode}`, {
            headers: { Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}` }
        });
        res.json(response.data.data);
    } catch (error: any) {
        console.error('[Paystack] Resolve Account Error:', error.response?.data || error.message);
        res.status(400).json({ message: 'Could not resolve account' });
    }
});

app.post('/withdraw-to-bank', authenticate, async (req: any, res: any) => {
    const { amount, accountNumber, bankCode, accountName, pin, remark } = req.body;
    const userId = req.userId;
    const withdrawAmount = parseFloat(amount);

    console.log(`[Withdraw-Bank] Request: User ${userId} Amount: ${withdrawAmount} to ${accountNumber} (${bankCode})`);

    if (withdrawAmount <= 0) {
        return res.status(400).json({ message: 'Invalid amount' });
    }

    try {
        // 1. Check Balance
        const user = await prisma.user.findUnique({ where: { id: userId } });

        if (user?.pin) {
            if (!pin || !(await bcrypt.compare(pin, user.pin))) {
                return res.status(401).json({ message: 'Invalid or missing transaction PIN' });
            }
        }

        if (!user || parseFloat(user.balance.toString()) < withdrawAmount) {
            console.warn(`[Withdraw-Bank] Insufficient funds for User ${userId}`);
            return res.status(400).json({ message: 'Insufficient funds' });
        }

        // 2. Create Transfer Recipient
        const recipientResponse = await axios.post('https://api.paystack.co/transferrecipient', {
            type: "nuban",
            name: accountName,
            account_number: accountNumber,
            bank_code: bankCode,
            currency: "NGN"
        }, {
            headers: { Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}` }
        });

        const recipientCode = recipientResponse.data.data.recipient_code;
        console.log(`[Withdraw-Bank] Recipient created: ${recipientCode}`);

        // 3. Deduct Balance & create pending transaction record
        await prisma.$transaction(async (tx) => {
            await tx.user.update({
                where: { id: userId },
                data: { balance: { decrement: withdrawAmount } },
            });
        });

        // 4. Initiate Transfer
        // Note: Ideally step 3 and 4 should be tighter, or 4 should handle failure by refunding using a reversal logic.
        try {
            const transferResponse = await axios.post('https://api.paystack.co/transfer', {
                source: "balance",
                amount: withdrawAmount * 100, // kobo
                recipient: recipientCode,
                reason: "Withdrawal from Fintech App"
            }, {
                headers: { Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}` }
            });

            console.log(`[Withdraw-Bank] Transfer initiated successfully: ${transferResponse.data.data.reference}`);

            await prisma.notification.create({
                data: {
                    userId: userId,
                    type: 'debit',
                    message: `External withdrawal of $${withdrawAmount.toFixed(2)} initiated to ${accountNumber}`
                }
            });

            // 5. Log Transaction
            await prisma.transaction.create({
                data: {
                    amount: withdrawAmount,
                    reference: transferResponse.data.data.reference,
                    status: 'success', // or 'pending' if tracking webhooks
                    senderId: userId, // Withdrawal from user
                    receiverId: userId, // Self (external)
                    remark: remark || `Withdrawal to ${accountNumber}`,
                } as any
            });

            res.json({ message: 'Withdrawal processing successfully' });

        } catch (transferError: any) {
            console.error('[Withdraw-Bank] Transfer Failed, refunding user:', transferError.response?.data || transferError.message);

            // Refund User
            await prisma.user.update({
                where: { id: userId },
                data: { balance: { increment: withdrawAmount } },
            });

            res.status(500).json({ message: 'Transfer failed. Your funds have been refunded.' });
        }

    } catch (error: any) {
        console.error('[Withdraw-Bank] System Error:', error);
        res.status(500).json({ message: 'Withdrawal failed' });
    }
});

app.post('/paystack/webhook', async (req, res) => {
    // Basic Webhook implementation for robust systems
    // Verify signature then update DB
    // For this task, strict verification via frontend redirect is implemented above.
    console.log(`[Webhook] Received Paystack webhook`);
    res.sendStatus(200);
});

// Notifications
app.get('/notifications', authenticate, async (req: any, res: any) => {
    try {
        const notifications = await prisma.notification.findMany({
            where: { userId: req.userId },
            orderBy: { createdAt: 'desc' },
            take: 20
        });
        res.json(notifications);
    } catch (error) {
        res.status(500).json({ message: 'Failed to fetch notifications' });
    }
});

app.put('/notifications/:id/read', authenticate, async (req: any, res: any) => {
    try {
        await prisma.notification.update({
            where: { id: parseInt(req.params.id), userId: req.userId },
            data: { isRead: true }
        });
        res.json({ message: 'Notification marked as read' });
    } catch (error) {
        res.status(500).json({ message: 'Failed to update notification' });
    }
});

// Profile & Security
app.put('/user/profile', authenticate, async (req: any, res: any) => {
    const { name, email, currentPassword } = req.body;
    try {
        const user = await prisma.user.findUnique({ where: { id: req.userId } });
        if (!user) return res.status(404).json({ message: 'User not found' });

        if (!currentPassword || !(await bcrypt.compare(currentPassword, user.password))) {
            return res.status(401).json({ message: 'Invalid current password' });
        }

        const updatedUser = await prisma.user.update({
            where: { id: req.userId },
            data: { name, email }
        });
        res.json({ user: { id: updatedUser.id, name: updatedUser.name, email: updatedUser.email, balance: updatedUser.balance } });
    } catch (error) {
        res.status(500).json({ message: 'Failed to update profile' });
    }
});

app.put('/user/security', authenticate, async (req: any, res: any) => {
    const { password, pin, currentPassword } = req.body;
    try {
        const user = await prisma.user.findUnique({ where: { id: req.userId } });
        if (!user) return res.status(404).json({ message: 'User not found' });

        if (!currentPassword || !(await bcrypt.compare(currentPassword, user.password))) {
            return res.status(401).json({ message: 'Invalid current password' });
        }

        const data: any = {};
        if (password) data.password = await bcrypt.hash(password, 10);
        if (pin) data.pin = await bcrypt.hash(pin, 10);

        await prisma.user.update({
            where: { id: req.userId },
            data
        });
        res.json({ message: 'Security settings updated' });
    } catch (error) {
        res.status(500).json({ message: 'Failed to update security settings' });
    }
});

// Helper to verify PIN
app.post('/user/verify-pin', authenticate, async (req: any, res: any) => {
    const { pin } = req.body;
    const user = await prisma.user.findUnique({ where: { id: req.userId } });
    if (!user || !user.pin) return res.status(400).json({ message: 'PIN not set' });

    const isValid = await bcrypt.compare(pin, user.pin);
    if (!isValid) return res.status(401).json({ message: 'Invalid PIN' });

    res.json({ valid: true });
});

app.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
});
