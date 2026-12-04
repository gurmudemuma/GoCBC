// Ethiopian Coffee Export Consortium Blockchain System (CECBS)
// Home Page - Professional Enterprise Flow

import React, { useEffect } from 'react';
import { useRouter } from 'next/router';
import { useAuth } from '@/contexts/AuthContext';
import LoadingScreen from '@/components/LoadingScreen';

export default function Home() {
  const router = useRouter();
  const { user, isAuthenticated, loading } = useAuth();

  useEffect(() => {
    if (!loading) {
      if (!isAuthenticated) {
        // Not authenticated → redirect to login
        router.replace('/login');
      } else if (user) {
        // CRITICAL: Check if user is rejected - redirect to resubmit page ONLY
        if (user.status === 'rejected') {
          router.replace('/resubmit-application');
          return;
        }

        // Authenticated → redirect to user's portal
        const portalRoutes: Record<string, string> = {
          ECTA: '/portals/ecta',
          ECX: '/portals/ecx',
          NBE: '/portals/nbe',
          BANKS: '/portals/banks',
          CUSTOMS: '/portals/customs',
          SHIPPING: '/portals/shipping',
          EXPORTER: '/portals/exporter',
          ADMIN: '/admin', // Super Admin Portal
          
          // Approver roles (portal admins)
          ECTA_APPROVER: '/portals/ecta',
          ECX_APPROVER: '/portals/ecx',
          NBE_APPROVER: '/portals/nbe',
          BANK_APPROVER: '/portals/banks',
          CUSTOMS_APPROVER: '/portals/customs',
          SHIPPING_APPROVER: '/portals/shipping',
          
          // ECTA sub-roles
          ECTA_OFFICER: '/portals/ecta',
          
          // ECX sub-roles
          ECX_OPERATOR: '/portals/ecx',
          
          // NBE sub-roles
          'NBE OFFICER': '/portals/nbe',
          NBE_ANALYST: '/portals/nbe',
          
          // BANKS sub-roles
          'BANK OFFICER': '/portals/banks',
          BANK_MAKER: '/portals/banks',
          BANK_CHECKER: '/portals/banks',
          'FOREX OFFICER': '/portals/banks',
          
          // CUSTOMS sub-roles
          CUSTOMS_INSPECTOR: '/portals/customs',
          
          // SHIPPING sub-roles
          SHIPPING_OPERATOR: '/portals/shipping',
        };
        
        const targetPortal = portalRoutes[user.role] || '/portals/ecta';
        router.replace(targetPortal);
      }
    }
  }, [isAuthenticated, user, loading, router]);

  // Show loading while checking authentication
  return <LoadingScreen message={isAuthenticated ? "Loading your portal..." : "Redirecting to login..."} />;
}
