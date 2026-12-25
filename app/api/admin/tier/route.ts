// app/api/admin/tier/route.ts
// Server-side admin handler for Boss tier subscriptions, approvals, rejections, email search, and manual grants.

import { NextRequest, NextResponse } from 'next/server';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { verifyAdminAccess } from '@/lib/utils/adminVerification';
import { isBossActive, isBossExpired, isBossLifetime, parseBossUntilMs } from '@/lib/tier';
import { autoDowngradeExpiredBossUsers } from '@/lib/serverTier';
import { normalizeRejectionReason } from '@/lib/rejectionReasons';
import { RejectError, notifyRejection } from '@/lib/rejectionEmail';
import '@/lib/firebaseAdmin';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const adminCheck = await verifyAdminAccess(req);
    if (!adminCheck.isAdmin) {
      return NextResponse.json({ success: false, error: adminCheck.error }, { status: 401 });
    }

    const { searchParams } = new URL(req.url);
    const searchQuery = searchParams.get('search')?.trim();
    const pendingOnly = searchParams.get('pending');

    const db = getFirestore();

    // ─────────────────────────────────────────────
    // 1. SEARCH USER BY EMAIL OR UID
    // ─────────────────────────────────────────────
    if (searchQuery) {
      // A. Try direct UID match
      const userDoc = await db.collection('users').doc(searchQuery).get();
      if (userDoc.exists) {
        return NextResponse.json({
          success: true,
          user: { id: userDoc.id, ...userDoc.data() },
        });
      }

      // B. Try matching email in Firestore users collection
      let emailSnap = await db.collection('users').where('email', '==', searchQuery).limit(5).get();
      if (emailSnap.empty) {
        emailSnap = await db.collection('users').where('email', '==', searchQuery.toLowerCase()).limit(5).get();
      }

      if (!emailSnap.empty) {
        const found = emailSnap.docs[0];
        return NextResponse.json({
          success: true,
          user: { id: found.id, ...found.data() },
        });
      }

      // C. Fallback: Lookup in Firebase Admin Auth by email
      try {
        const authUser = await getAuth().getUserByEmail(searchQuery);
        if (authUser) {
          const docSnap = await db.collection('users').doc(authUser.uid).get();
          const docData = docSnap.exists ? docSnap.data() : null;
          return NextResponse.json({
            success: true,
            user: {
              id: authUser.uid,
              name: docData?.name || authUser.displayName || authUser.email?.split('@')[0] || 'User',
              email: authUser.email,
              displayName: authUser.displayName,
              accountTier: docData?.accountTier || 'Bro',
              bossUntil: docData?.bossUntil || 0,
              createdAt: docData?.createdAt || authUser.metadata.creationTime,
              provider: authUser.providerData[0]?.providerId || 'email',
              ...docData,
            },
          });
        }
      } catch {
        // Auth user not found
      }

      return NextResponse.json(
        { success: false, error: `No registered user found with email or UID: "${searchQuery}"` },
        { status: 404 }
      );
    }

    // ─────────────────────────────────────────────
    // 2. FETCH ACTIVE BOSS USERS (LIVE BOSS DIRECTORY)
    // ─────────────────────────────────────────────
    const view = searchParams.get('view')?.trim();
    if (view === 'active' || searchParams.get('status') === 'active') {
      const nowMs = Date.now();

      // 🔄 Auto-downgrade any expired Boss users before building the active directory
      await autoDowngradeExpiredBossUsers(db);

      const bossTierSnap = await db.collection('users').where('accountTier', '==', 'Boss').get();

      const userMap = new Map<string, any>();
      for (const docSnap of bossTierSnap.docs) {
        userMap.set(docSnap.id, { id: docSnap.id, ...docSnap.data() });
      }

      // Check users where bossUntil > nowMs as a safeguard
      try {
        const bossUntilSnap = await db.collection('users').where('bossUntil', '>', nowMs).limit(500).get();
        for (const docSnap of bossUntilSnap.docs) {
          if (!userMap.has(docSnap.id)) {
            userMap.set(docSnap.id, { id: docSnap.id, ...docSnap.data() });
          }
        }
      } catch {
        // Fallback if composite index on bossUntil is building
      }

      const activeUsers: any[] = [];
      for (const [uid, u] of userMap.entries()) {
        // 🔒 Strict validation: Do not include expired users in active directory
        if (!isBossActive(u, nowMs)) {
          continue;
        }

        const bossUntilMs = parseBossUntilMs(u.bossUntil);
        const daysRemaining = bossUntilMs > nowMs ? Math.max(1, Math.ceil((bossUntilMs - nowMs) / 86400000)) : null;
        const plan = u.lastBossPlan || (daysRemaining && daysRemaining > 150 ? 'Semester Boss (185 Days)' : 'Monthly Boss (31 Days)');
        const isTrial = Boolean(plan.toLowerCase().includes('trial') || plan.toLowerCase().includes('7 day'));

        activeUsers.push({
          uid,
          name: u.name || u.displayName || (u.email ? u.email.split('@')[0] : 'Trader'),
          email: u.email || null,
          photoURL: u.photoURL || null,
          accountTier: u.accountTier || 'Boss',
          lastBossPlan: plan,
          bossUntil: bossUntilMs || null,
          bossSince: u.bossSince ? (typeof u.bossSince.toDate === 'function' ? u.bossSince.toDate().toISOString() : u.bossSince) : null,
          expiresAt: bossUntilMs > 0 ? new Date(bossUntilMs).toISOString() : null,
          daysRemaining,
          isLifetimeOrUnlimited: isBossLifetime(u),
          isTrial,
          redeemedPromoCodes: Array.isArray(u.redeemedPromoCodes) ? u.redeemedPromoCodes : [],
          createdAt: u.createdAt || null,
        });
      }

      // Sort: active users with earliest expiry or highest remaining
      activeUsers.sort((a, b) => {
        if (a.bossUntil && b.bossUntil) return b.bossUntil - a.bossUntil;
        if (a.bossUntil) return -1;
        if (b.bossUntil) return 1;
        return 0;
      });

      return NextResponse.json({
        success: true,
        activeUsers,
        totalCount: activeUsers.length,
      });
    }

    // ─────────────────────────────────────────────
    // 3. FETCH EXPIRED BOSS USERS (FOR RE-ENGAGEMENT / PROMO CAMPAIGNS)
    // ─────────────────────────────────────────────
    if (view === 'expired' || searchParams.get('status') === 'expired') {
      const nowMs = Date.now();
      const usersSnap = await db.collection('users').limit(10000).get();

      const expiredUsers: any[] = [];
      for (const docSnap of usersSnap.docs) {
        const u = docSnap.data();
        const bossUntilMs = parseBossUntilMs(u.bossUntil);

        const isCurrentlyBoss = isBossActive(u, nowMs);
        if (isCurrentlyBoss) continue;

        const hadBoss = Boolean(
          bossUntilMs > 0 ||
          u.bossSince ||
          u.lastBossPlan
        );

        if (hadBoss) {
          const plan = u.lastBossPlan || (bossUntilMs > 0 ? 'Boss Tier' : 'Past Access');
          const isTrial = Boolean(plan.toLowerCase().includes('trial') || plan.toLowerCase().includes('7 day'));
          const daysExpiredAgo = bossUntilMs > 0 ? Math.max(0, Math.floor((nowMs - bossUntilMs) / 86400000)) : null;

          expiredUsers.push({
            uid: docSnap.id,
            name: u.name || u.displayName || (u.email ? u.email.split('@')[0] : 'Trader'),
            email: u.email || null,
            lastBossPlan: plan,
            bossUntil: bossUntilMs || null,
            bossSince: u.bossSince ? (typeof u.bossSince.toDate === 'function' ? u.bossSince.toDate().toISOString() : u.bossSince) : null,
            expiredAt: bossUntilMs > 0 ? new Date(bossUntilMs).toISOString() : null,
            daysExpiredAgo,
            isTrial,
            redeemedPromoCodes: Array.isArray(u.redeemedPromoCodes) ? u.redeemedPromoCodes : [],
          });
        }
      }

      // Sort by bossUntil descending (most recently expired first)
      expiredUsers.sort((a, b) => (b.bossUntil || 0) - (a.bossUntil || 0));

      return NextResponse.json({
        success: true,
        expiredUsers,
        totalCount: expiredUsers.length,
      });
    }

    // ─────────────────────────────────────────────
    // 3. FETCH REQUESTS BY STATUS (pending, approved, rejected, or all)
    // ─────────────────────────────────────────────
    const statusQuery = searchParams.get('status')?.trim();
    if (statusQuery || pendingOnly === 'true') {
      const targetStatus = statusQuery || (pendingOnly === 'true' ? 'pending' : null);
      const toCreatedAtMs = (val: unknown): number => {
        if (!val) return 0;
        if (typeof val === 'number') return val;
        if (typeof val === 'string') {
          const t = Date.parse(val);
          return Number.isNaN(t) ? 0 : t;
        }
        if (typeof val === 'object') {
          const obj = val as { toMillis?: () => number; _seconds?: number; seconds?: number };
          if (typeof obj.toMillis === 'function') return obj.toMillis();
          if (typeof obj._seconds === 'number') return obj._seconds * 1000;
          if (typeof obj.seconds === 'number') return obj.seconds * 1000;
        }
        return 0;
      };

      if (targetStatus && targetStatus !== 'all' && targetStatus !== 'manual') {
        // Filter on a single field and sort in memory — avoids requiring a
        // Firestore composite index on (status, createdAt).
        const snap = await db
          .collection('boss_requests')
          .where('status', '==', targetStatus)
          .get();
        const requests = snap.docs
          .map<Record<string, unknown> & { id: string }>((d) => ({ ...d.data(), id: d.id }))
          .sort((a, b) => toCreatedAtMs(b.createdAt) - toCreatedAtMs(a.createdAt))
          .slice(0, 50);
        return NextResponse.json({ success: true, requests });
      }

      const snap = await db
        .collection('boss_requests')
        .orderBy('createdAt', 'desc')
        .limit(50)
        .get();
      const requests = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      return NextResponse.json({ success: true, requests });
    }

    // ─────────────────────────────────────────────
    // 4. STATS SUMMARY
    // ─────────────────────────────────────────────
    // 🔄 Auto-downgrade any expired Boss users so stats counts are exact
    await autoDowngradeExpiredBossUsers(db);

    const [pendingSnap, approvedSnap, rejectedSnap, activeBossSnap] = await Promise.all([
      db.collection('boss_requests').where('status', '==', 'pending').count().get(),
      db.collection('boss_requests').where('status', '==', 'approved').count().get(),
      db.collection('boss_requests').where('status', '==', 'rejected').count().get(),
      db.collection('users').where('accountTier', '==', 'Boss').count().get(),
    ]);

    let expiredBossCount = 0;
    try {
      const expiredQuerySnap = await db.collection('users').where('bossUntil', '>', 0).where('bossUntil', '<=', Date.now()).count().get();
      expiredBossCount = expiredQuerySnap.data().count;
    } catch {
      // Fallback if index is not ready
    }

    return NextResponse.json({
      success: true,
      stats: {
        pendingCount: pendingSnap.data().count,
        approvedCount: approvedSnap.data().count,
        rejectedCount: rejectedSnap.data().count,
        activeBossCount: activeBossSnap.data().count,
        expiredBossCount,
      },
    });
  } catch (error: any) {
    console.error('❌ Admin tier GET error:', error);
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const adminCheck = await verifyAdminAccess(req);
    if (!adminCheck.isAdmin) {
      return NextResponse.json({ success: false, error: adminCheck.error }, { status: 401 });
    }

    const body = await req.json();
    const { action, requestId, userId, email, durationDays, rejectionReason } = body;

    // 🔒 M-3: Whitelist valid subscription durations. Only these exact day counts
    // are allowed for Boss grants. Any other value (e.g. 36500 for "100 years")
    // is rejected — even if it comes from a legitimate admin session that was
    // confused or compromised. The UI only presents these four options anyway.
    const ALLOWED_DAYS = [7, 31, 185, 365];
    const safeDays = (d: unknown): number => {
      const n = typeof d === 'number' ? d : parseInt(String(d), 10);
      return ALLOWED_DAYS.includes(n) ? n : 31;
    };

    const db = getFirestore();


    // ─────────────────────────────────────────────
    // 1. REJECT REQUEST
    // ─────────────────────────────────────────────
    if (action === 'reject') {
      if (!requestId) {
        return NextResponse.json({ success: false, error: 'Missing requestId' }, { status: 400 });
      }

      const requestRef = db.collection('boss_requests').doc(requestId);
      const reason = normalizeRejectionReason(rejectionReason, 'Payment could not be verified');

      // Transaction so a concurrent approve can't be overwritten to "rejected".
      let requestData: FirebaseFirestore.DocumentData | undefined;
      try {
        requestData = await db.runTransaction(async (tx) => {
          const snap = await tx.get(requestRef);
          if (!snap.exists) throw new RejectError('Request not found', 404);
          const data = snap.data();
          if (data?.status !== 'pending') throw new RejectError('Request is already processed', 409);
          tx.update(requestRef, {
            status: 'rejected',
            processedAt: FieldValue.serverTimestamp(),
            processedBy: adminCheck.uid,
            rejectionReason: reason,
          });
          return data;
        });
      } catch (err) {
        if (err instanceof RejectError) {
          return NextResponse.json({ success: false, error: err.message }, { status: err.status });
        }
        throw err;
      }

      const email = await notifyRejection(requestData?.userId, {
        userName: requestData?.userName,
        kind: 'boss',
        amountBdt: requestData?.amount,
        planName: requestData?.planName,
        trxId: requestData?.transactionId,
        reason,
      });
      // Only the boolean: the trader can read this doc, provider errors stay in server logs.
      await requestRef.update({ rejectionEmailSent: email.sent }).catch(() => {});

      return NextResponse.json({
        success: true,
        emailSent: email.sent,
        message: email.sent ? 'Boss request rejected and emailed' : `Boss request rejected (email not sent: ${email.error})`,
      });
    }

    // ─────────────────────────────────────────────
    // 2. APPROVE REQUEST (1-CLICK DIRECT)
    // ─────────────────────────────────────────────
    if (action === 'approve') {
      if (!requestId || !userId) {
        return NextResponse.json({ success: false, error: 'Missing requestId or userId' }, { status: 400 });
      }

      const requestRef = db.collection('boss_requests').doc(requestId);
      const userRef = db.collection('users').doc(userId);

      let calculatedUntil = 0;
      let targetUserName = '';

      await db.runTransaction(async (transaction) => {
        const requestDoc = await transaction.get(requestRef);
        if (!requestDoc.exists) throw new Error('Request not found');

        const requestData = requestDoc.data();
        if (requestData?.status !== 'pending') {
          throw new Error(`Request is already ${requestData?.status}`);
        }

        // Use admin-supplied override if present and whitelisted, otherwise fall back
        // to the duration stored on the request (which was validated by Firestore rules
        // to be in [31, 185] at submission time).
        const requestedDays = durationDays ?? requestData?.durationDays;
        const days = safeDays(requestedDays);
        const userDoc = await transaction.get(userRef);
        const userData = userDoc.exists ? userDoc.data() : null;
        targetUserName = userData?.name || requestData?.userName || 'User';

        // If user is already active Boss, extend from their current expiry; otherwise start from now
        const now = Date.now();
        const currentUntil = (userData?.bossUntil && userData.bossUntil > now) ? userData.bossUntil : now;
        const newBossUntil = currentUntil + (days * 86400 * 1000);
        calculatedUntil = newBossUntil;

        // Update user to Boss (Server-side authoritative write)
        transaction.set(
          userRef,
          {
            accountTier: 'Boss',
            bossUntil: newBossUntil,
            bossSince: userData?.bossSince || FieldValue.serverTimestamp(),
            lastBossPlan: requestData?.planName || (days >= 180 ? 'Semester Boss' : 'Monthly Boss'),
            updatedAt: FieldValue.serverTimestamp(),
          },
          { merge: true }
        );

        // Mark request approved
        transaction.update(requestRef, {
          status: 'approved',
          processedAt: FieldValue.serverTimestamp(),
          processedBy: adminCheck.uid,
          grantedUntil: newBossUntil,
        });
      });

      console.log(`✅ Admin ${adminCheck.uid} approved Boss tier for user ${userId} (${targetUserName}, request ${requestId})`);
      return NextResponse.json({
        success: true,
        message: `Boss tier activated successfully for ${targetUserName}!`,
        bossUntil: calculatedUntil,
      });
    }

    // ─────────────────────────────────────────────
    // 3. MANUAL DIRECT GRANT (BY USERID OR EMAIL)
    // ─────────────────────────────────────────────
    if (action === 'manual_grant') {
      let targetUid = userId?.trim();
      const targetEmail = (email || body.userEmail)?.trim();

      // If no UID provided, resolve via email
      if (!targetUid && targetEmail) {
        let emailSnap = await db.collection('users').where('email', '==', targetEmail).limit(1).get();
        if (emailSnap.empty) {
          emailSnap = await db.collection('users').where('email', '==', targetEmail.toLowerCase()).limit(1).get();
        }

        if (!emailSnap.empty) {
          targetUid = emailSnap.docs[0].id;
        } else {
          try {
            const authUser = await getAuth().getUserByEmail(targetEmail);
            targetUid = authUser.uid;
          } catch {
            return NextResponse.json(
              { success: false, error: `No registered user found with email: ${targetEmail}` },
              { status: 404 }
            );
          }
        }
      }

      if (!targetUid) {
        return NextResponse.json({ success: false, error: 'Missing userId or email to grant Boss tier' }, { status: 400 });
      }

      const days = safeDays(durationDays);
      const userRef = db.collection('users').doc(targetUid);
      const userDoc = await userRef.get();

      const userData = userDoc.exists ? userDoc.data() : null;
      const now = Date.now();
      const currentUntil = (userData?.bossUntil && userData.bossUntil > now) ? userData.bossUntil : now;
      const newBossUntil = currentUntil + (days * 86400 * 1000);

      await userRef.set(
        {
          accountTier: 'Boss',
          bossUntil: newBossUntil,
          bossSince: userData?.bossSince || FieldValue.serverTimestamp(),
          lastBossPlan: `Admin Manual Grant (${days} Days)`,
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );

      console.log(`👑 Admin ${adminCheck.uid} manually granted Boss tier to ${targetUid} (${userData?.email || targetEmail || 'no-email'}) for ${days} days`);
      return NextResponse.json({
        success: true,
        message: `Boss tier granted to ${userData?.name || targetEmail || targetUid} for ${days} days!`,
        userId: targetUid,
        bossUntil: newBossUntil,
      });
    }

    // ─────────────────────────────────────────────
    // 4. REVOKE BOSS TIER (REVERT TO BRO)
    // ─────────────────────────────────────────────
    if (action === 'revoke') {
      let targetUid = userId?.trim();
      const targetEmail = (email || body.userEmail)?.trim();

      if (!targetUid && targetEmail) {
        let emailSnap = await db.collection('users').where('email', '==', targetEmail).limit(1).get();
        if (emailSnap.empty) {
          emailSnap = await db.collection('users').where('email', '==', targetEmail.toLowerCase()).limit(1).get();
        }
        if (!emailSnap.empty) {
          targetUid = emailSnap.docs[0].id;
        } else {
          try {
            const authUser = await getAuth().getUserByEmail(targetEmail);
            targetUid = authUser.uid;
          } catch {
            return NextResponse.json({ success: false, error: 'User not found' }, { status: 404 });
          }
        }
      }

      if (!targetUid) {
        return NextResponse.json({ success: false, error: 'Missing userId or email' }, { status: 400 });
      }

      const userRef = db.collection('users').doc(targetUid);
      await userRef.set(
        {
          accountTier: 'Bro',
          bossUntil: 0,
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );

      console.log(`🛡️ Admin ${adminCheck.uid} revoked Boss tier from ${targetUid}`);
      return NextResponse.json({ success: true, message: 'User reverted to Bro tier' });
    }

    return NextResponse.json({ success: false, error: 'Invalid action' }, { status: 400 });
  } catch (error: any) {
    console.error('❌ Admin tier action error:', error);
    return NextResponse.json({ success: false, error: error.message || 'Action failed' }, { status: 500 });
  }
}
