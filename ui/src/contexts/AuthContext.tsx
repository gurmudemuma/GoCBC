// Ethiopian Coffee Export Consortium Blockchain System (CECBS)
// Authentication Context - Unified Login System

import React, { createContext, useContext, useState, useEffect, ReactNode } from 'react';
import { useRouter } from 'next/router';
import api from '@/utils/api';
import logger from '@/utils/logger';
import LoadingScreen from '@/components/LoadingScreen';

const authDebugEnabled = process.env.NEXT_PUBLIC_DEBUG_AUTH === 'true';
const authDebugLog = (...args: any[]) => {
  if (authDebugEnabled) logger.debug(...args);
};
const authDebugWarn = (...args: any[]) => {
  if (authDebugEnabled) logger.warn(...args);
};

export type UserRole = 
  // Primary organization roles
  | 'ECTA' 
  | 'ECX' 
  | 'NBE' 
  | 'BANKS' 
  | 'CUSTOMS' 
  | 'SHIPPING' 
  | 'EXPORTER' 
  | 'ADMIN'
  // Portal Administrator roles (_APPROVER suffix)
  | 'NBE_APPROVER'
  | 'ECTA_APPROVER'
  | 'ECX_APPROVER'
  | 'BANK_APPROVER'
  | 'CUSTOMS_APPROVER'
  | 'SHIPPING_APPROVER'
  // ECTA specific roles
  | 'ECTA_SUPERVISOR'
  | 'ECTA_INSPECTOR'
  | 'ECTA_OFFICER'
  // ECX specific roles
  | 'ECX_OPERATOR'
  // NBE specific roles
  | 'NBE OFFICER'
  | 'NBE_ANALYST'
  // Banks specific roles (maker-checker model)
  | 'BANK OFFICER'
  | 'BANK_MAKER'
  | 'BANK_CHECKER'
  | 'FOREX OFFICER'
  // Customs specific roles
  | 'CUSTOMS_INSPECTOR'
  // Shipping specific roles
  | 'SHIPPING_OPERATOR';

export interface User {
  id: string;
  username: string;
  email: string;
  fullName: string;
  role: UserRole;
  organization: string;
  permissions: string[];
  status?: string; // 'active', 'inactive', 'suspended', 'rejected'
  avatar?: string;
  phone?: string;
  lastLogin?: string;
}

interface AuthContextType {
  user: User | null;
  loading: boolean;
  login: (username: string, password: string) => Promise<void>;
  logout: () => void;
  isAuthenticated: boolean;
  hasPermission: (permission: string) => boolean;
  hasRole: (role: UserRole | UserRole[]) => boolean;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};

interface AuthProviderProps {
  children: ReactNode;
}

export const AuthProvider: React.FC<AuthProviderProps> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const router = useRouter();

  // Check if user is already logged in on mount
  useEffect(() => {
    checkAuth();
  }, []); // Only run once on mount

  // Refresh only while a user session is active. Otherwise anonymous visitors
  // would periodically call the protected refresh endpoint and be treated as
  // expired sessions by the API client's 401 handler.
  useEffect(() => {
    if (!user) return;

    const refreshInterval = setInterval(() => {
      refreshToken();
    }, 10 * 60 * 1000); // 10 minutes for cookie mode

    return () => clearInterval(refreshInterval);
  }, [user]);

  // Global check: If user is rejected and tries to access any page other than resubmit, redirect
  useEffect(() => {
    if (!loading && user && user.role === 'EXPORTER' && user.status === 'rejected') {
      const allowedPaths = ['/resubmit-application', '/login'];
      if (!allowedPaths.includes(router.pathname)) {
        authDebugWarn(`Rejected user blocked from accessing ${router.pathname} - redirecting to resubmit page`);
        router.replace('/resubmit-application');
      }
    }

    // Block inactive applicants from accessing portals
    if (!loading && user && user.status === 'inactive' && user.role === 'EXPORTER') {
      const allowedPaths = ['/application-status', '/login'];
      if (!allowedPaths.includes(router.pathname)) {
        authDebugWarn(`Inactive applicant blocked from accessing ${router.pathname} - redirecting to application status page`);
        router.replace('/application-status');
      }
    }
  }, [user, loading, router.pathname]);

  const checkAuth = async () => {
    try {
      // For cookie-based auth, credentials are automatically sent
      // For legacy auth, check localStorage for token
      const token = localStorage.getItem('authToken');
      const storedUser = localStorage.getItem('user');
      
      // Try to validate session (works for both cookie and token auth)
      try {
        // Try cookie-based validation first (cookie mode)
        const response = await api.get('/auth/validate', {
          withCredentials: true, // Important: send cookies
        });
        
        // Session is valid
        if (response.data.success) {
          // Fetch current user data
          const meResponse = await api.get('/auth/me', {
            withCredentials: true,
          });
          
          if (meResponse.data.success && meResponse.data.data.user) {
            const userData = meResponse.data.data.user;
            
            // Normalize role to uppercase
            if (userData.role && typeof userData.role === 'string') {
              userData.role = userData.role.toUpperCase() as UserRole;
            }
            
            setUser(userData);
            
            // Store user data for offline access (not token - that's in HttpOnly cookie)
            localStorage.setItem('user', JSON.stringify(userData));
            
            // Clear any old authToken (legacy mode token) since we're in cookie mode
            if (token) {
              authDebugLog('Clearing old legacy token - now using cookie mode');
              localStorage.removeItem('authToken');
            }
          }
        } else {
          // Session validation failed, clear session
          authDebugWarn('Session validation failed, clearing session');
          localStorage.removeItem('authToken');
          localStorage.removeItem('user');
        }
      } catch (error: any) {
        // An expired access cookie does not necessarily mean the session has
        // ended. Try rotating it with the refresh cookie before falling back
        // to legacy bearer-token validation or clearing the session.
        try {
          const refreshResponse = await api.post('/auth/refresh', {}, {
            withCredentials: true,
          });

          if (refreshResponse.data.success && refreshResponse.data.data.cookieAuth) {
            const meResponse = await api.get('/auth/me', {
              withCredentials: true,
            });

            if (meResponse.data.success && meResponse.data.data.user) {
              const userData = meResponse.data.data.user;
              if (userData.role && typeof userData.role === 'string') {
                userData.role = userData.role.toUpperCase() as UserRole;
              }

              setUser(userData);
              localStorage.setItem('user', JSON.stringify(userData));
              if (token) localStorage.removeItem('authToken');
              return;
            }
          }
        } catch (refreshError: any) {
          if (refreshError.response?.status !== 401) {
            authDebugWarn('Cookie session refresh during restore failed:', refreshError);
          }
        }

        // Cookie validation failed - try with token if available (legacy mode)
        if (token) {
          try {
            const response = await api.get('/auth/validate', {
              headers: { Authorization: `Bearer ${token}` },
              withCredentials: true,
            });
            
            if (response.data.success && storedUser) {
              const userData = JSON.parse(storedUser);
              
              // Normalize role to uppercase
              if (userData.role && typeof userData.role === 'string') {
                userData.role = userData.role.toUpperCase() as UserRole;
              }
              
              setUser(userData);
              checkTokenExpiry(token);
            } else {
              throw new Error('Token validation failed');
            }
          } catch (tokenError) {
            // Both cookie and token validation failed - clear everything
            authDebugWarn('Both cookie and token validation failed, clearing session');
            localStorage.removeItem('authToken');
            localStorage.removeItem('user');
            
            // Don't redirect if user is on login page or landing page
            const publicPaths = ['/login', '/', '/register-exporter'];
            if (!publicPaths.includes(router.pathname)) {
              router.push('/login');
            }
          }
        } else {
          // No cookie, no token - session is invalid
          authDebugWarn('No valid session found, clearing any stale data');
          localStorage.removeItem('authToken');
          localStorage.removeItem('user');
          
          // Don't redirect if user is on login page or landing page
          const publicPaths = ['/login', '/', '/register-exporter'];
          if (!publicPaths.includes(router.pathname)) {
            router.push('/login');
          }
        }
      }
    } catch (error) {
      // Silent failure - just clear invalid data
      logger.error('Failed to restore session:', error);
      localStorage.removeItem('authToken');
      localStorage.removeItem('user');
    } finally {
      setLoading(false);
    }
  };

  const checkTokenExpiry = (token: string) => {
    try {
      // Decode JWT token (without verification - just to check expiry)
      const payload = JSON.parse(atob(token.split('.')[1]));
      const expiryTime = payload.exp * 1000; // Convert to milliseconds
      const currentTime = Date.now();
      const timeUntilExpiry = expiryTime - currentTime;
      
      // If token expires in less than 2 hours, refresh it
      if (timeUntilExpiry < 2 * 60 * 60 * 1000) {
        authDebugLog('Token expiring soon, refreshing...');
        refreshToken();
      }
    } catch (error) {
      logger.error('Failed to check token expiry:', error);
    }
  };

  const refreshToken = async () => {
    try {
      const token = localStorage.getItem('authToken');
      
      // Call refresh endpoint (supports both cookie and legacy mode)
      const response = await api.post('/auth/refresh', {}, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        withCredentials: true, // Important: send cookies for refresh token
      });
      
      if (response.data.success) {
        // Cookie mode - no token in response
        if (response.data.data.cookieAuth) {
          authDebugLog('Token refreshed successfully (cookie mode)');
          // No need to store token, it's in HttpOnly cookie
        } 
        // Legacy mode - token in response
        else if (response.data.data.token) {
          const newToken = response.data.data.token;
          localStorage.setItem('authToken', newToken);
          authDebugLog('Token refreshed successfully (legacy mode)');
        }
      }
    } catch (error: any) {
      logger.error('Failed to refresh token:', error);
      // If refresh fails and we get 401, user needs to login again
      if (error.response?.status === 401) {
        authDebugWarn('Refresh token expired, logging out');
        logout();
      }
    }
  };

  const login = async (username: string, password: string) => {
    try {
      authDebugLog('Attempting login for user:', username);
      const response = await api.post('/auth/login', 
        { username, password },
        { withCredentials: true } // Important: allow cookies to be set
      );
      
      if (!response.data || !response.data.success) {
        throw new Error(response.data?.error?.message || 'Login failed - invalid response from server');
      }
      
      const responseData = response.data.data;
      
      // Cookie mode - no token in response
      if (responseData.cookieAuth) {
        authDebugLog('Login successful (cookie mode)');
        const userData = responseData.user;
        localStorage.removeItem('authToken');
        
        // Normalize role to uppercase
        if (userData.role && typeof userData.role === 'string') {
          userData.role = userData.role.toUpperCase() as UserRole;
        }
        
        // Store user data only (token is in HttpOnly cookie)
        localStorage.setItem('user', JSON.stringify(userData));
        setUser(userData);
        
        // Handle special statuses
        if (userData.role === 'EXPORTER' && userData.status === 'rejected') {
          authDebugLog('User has rejected status, redirecting to resubmission page');
          router.push('/resubmit-application');
          return;
        }
        
        if (userData.role === 'EXPORTER' && userData.status === 'inactive') {
          authDebugLog('User is an applicant with pending application');
          router.push('/application-status');
          return;
        }
        
        // Redirect to portal
        const roleRoute = getPortalRoute(userData.role);
        authDebugLog('Redirecting to portal:', roleRoute);
        router.push(roleRoute);
      }
      // Legacy mode - token in response
      else {
        const { token, user: userData } = responseData;
        
        if (!token || !userData) {
          throw new Error('Login failed - missing token or user data');
        }
        
        // Normalize role to uppercase
        if (userData.role && typeof userData.role === 'string') {
          userData.role = userData.role.toUpperCase() as UserRole;
        }
        
        authDebugLog('Login successful (legacy mode) for user:', userData.username, 'Role:', userData.role);
        
        // Store token and user data
        localStorage.setItem('authToken', token);
        localStorage.setItem('user', JSON.stringify(userData));
        setUser(userData);

        // Handle special statuses
        if (userData.role === 'EXPORTER' && userData.status === 'rejected') {
          authDebugLog('User has rejected status, redirecting to resubmission page');
          router.push('/resubmit-application');
          return;
        }

        if (userData.role === 'EXPORTER' && userData.status === 'inactive') {
          authDebugLog('User is an applicant with pending application');
          router.push('/application-status');
          return;
        }

        // Redirect to portal
        const roleRoute = getPortalRoute(userData.role);
        authDebugLog('Redirecting to portal:', roleRoute);
        router.push(roleRoute);
      }
    } catch (error: any) {
      logger.error('Login error:', error);
      
      // Better error message extraction
      let errorMessage = 'Login failed';
      
      if (error.response?.data?.error?.message) {
        errorMessage = error.response.data.error.message;
      } else if (error.response?.data?.message) {
        errorMessage = error.response.data.message;
      } else if (error.message) {
        errorMessage = error.message;
      } else if (error.response?.status === 401) {
        errorMessage = 'Invalid username or password';
      } else if (error.response?.status === 500) {
        errorMessage = 'Server error - please try again later';
      } else if (!error.response) {
        errorMessage = 'Cannot connect to server - please check your connection';
      }
      
      throw new Error(errorMessage);
    }
  };

  // Helper function to get portal route based on role
  const getPortalRoute = (role: string): string => {
    const normalizedRole = String(role || '').toUpperCase();

    const portalRoutes: Record<string, string> = {
      ECTA: '/portals/ecta',
      ECTA_APPROVER: '/portals/ecta',
      ECTA_OFFICER: '/portals/ecta',
      ECX: '/portals/ecx',
      ECX_APPROVER: '/portals/ecx',
      ECX_OPERATOR: '/portals/ecx',
      NBE: '/portals/nbe',
      NBE_APPROVER: '/portals/nbe',
      NBE_ANALYST: '/portals/nbe',
      'NBE OFFICER': '/portals/nbe',
      BANKS: '/portals/banks',
      BANK_APPROVER: '/portals/banks',
      BANK_MAKER: '/portals/banks',
      BANK_CHECKER: '/portals/banks',
      'BANK OFFICER': '/portals/banks',
      'FOREX OFFICER': '/portals/banks',
      CUSTOMS: '/portals/customs',
      CUSTOMS_APPROVER: '/portals/customs',
      CUSTOMS_INSPECTOR: '/portals/customs',
      SHIPPING: '/portals/shipping',
      SHIPPING_APPROVER: '/portals/shipping',
      SHIPPING_OPERATOR: '/portals/shipping',
      EXPORTER: '/portals/exporter',
      ADMIN: '/admin',
      // Backward-compatible legacy labels
      'QUALITY INSPECTOR': '/portals/ecta',
      'LAB ANALYST': '/portals/ecta',
      'PHYTOSANITARY OFFICER': '/portals/ecta',
      'LICENSE OFFICER': '/portals/ecta',
      'PERMIT OFFICER': '/portals/ecta',
      'ECTA OFFICER': '/portals/ecta',
      'GRADING OFFICER': '/portals/ecx',
      'WAREHOUSE OFFICER': '/portals/ecx',
      'REGISTRATION OFFICER': '/portals/ecx',
      'RELEASE OFFICER': '/portals/ecx',
      'ECX OFFICER': '/portals/ecx',
      'SCREENING OFFICER': '/portals/nbe',
      'COMPLIANCE OFFICER': '/portals/nbe',
      'EXCHANGE RATE OFFICER': '/portals/nbe',
      'SETTLEMENT OFFICER': '/portals/nbe',
      'BRANCH MANAGER': '/portals/banks',
      'TRADE FINANCE OFFICER': '/portals/banks',
      'CREDIT ANALYST': '/portals/banks',
      'LC OFFICER': '/portals/banks',
      'CUSTOMS OFFICER': '/portals/customs',
      'INSPECTION OFFICER': '/portals/customs',
      'CLEARANCE OFFICER': '/portals/customs',
      'RISK ANALYST': '/portals/customs',
      'ASYCUDA OFFICER': '/portals/customs',
      'DUTY ASSESSMENT OFFICER': '/portals/customs',
      'LOGISTICS OFFICER': '/portals/shipping',
      'DOCUMENTATION OFFICER': '/portals/shipping',
      'OPERATIONS MANAGER': '/portals/shipping',
      'SHIPPING COORDINATOR': '/portals/shipping',
      'FREIGHT FORWARDER': '/portals/shipping',
    };

    return portalRoutes[normalizedRole] || '/portals/ecta';
  };

  const logout = () => {
    // Call logout endpoint to revoke tokens and clear cookies
    api.post('/auth/logout', {}, { 
      withCredentials: true,
      headers: localStorage.getItem('authToken') 
        ? { Authorization: `Bearer ${localStorage.getItem('authToken')}` }
        : {}
    }).catch((error) => {
      logger.error('Logout API call failed:', error);
      // Continue with client-side logout even if API call fails
    });
    
    // Clear client-side storage
    localStorage.removeItem('authToken');
    localStorage.removeItem('user');
    setUser(null);
    router.push('/login');
  };

  const hasPermission = (permission: string): boolean => {
    return user?.permissions.includes(permission) || false;
  };

  const hasRole = (role: UserRole | UserRole[]): boolean => {
    if (!user) return false;
    if (Array.isArray(role)) {
      return role.includes(user.role);
    }
    return user.role === role;
  };

  const value: AuthContextType = {
    user,
    loading,
    login,
    logout,
    isAuthenticated: !!user,
    hasPermission,
    hasRole,
  };

  // Show professional loading screen while checking authentication
  if (loading) {
    return (
      <AuthContext.Provider value={value}>
        <LoadingScreen message="Authenticating..." />
      </AuthContext.Provider>
    );
  }

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};
