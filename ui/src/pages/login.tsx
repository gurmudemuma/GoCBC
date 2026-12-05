// Ethiopian Coffee Export Consortium Blockchain System (CECBS)
// Professional Enterprise Login Page - 2026

import React, { useState, useEffect, useRef } from 'react';
import {
  Box,
  Container,
  TextField,
  Button,
  Typography,
  Alert,
  InputAdornment,
  IconButton,
  CircularProgress,
  Divider,
  Grid,
  Stack,
  alpha,
  useTheme,
  Checkbox,
  FormControlLabel,
  Chip,
  Fade,
  Zoom,
  Paper,
} from '@mui/material';
import {
  Visibility,
  VisibilityOff,
  Lock,
  Person,
  Coffee,
} from '@mui/icons-material';
import { useAuth } from '@/contexts/AuthContext';
import { useRouter } from 'next/router';

const ProfessionalLoginPage: React.FC = () => {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [mounted, setMounted] = useState(false);
  const { login, isAuthenticated } = useAuth();
  const router = useRouter();
  const theme = useTheme();

  useEffect(() => {
    setMounted(true);
    const savedUsername = localStorage.getItem('rememberedUsername');
    if (savedUsername) {
      setUsername(savedUsername);
      setRememberMe(true);
    }
    if (router.query.error === 'session_expired') {
      setError('Your session has expired. Please log in again.');
    }
  }, [router.query]);

  // Set when this page's own form submits a login. AuthContext.login()
  // already pushes the role portal on success; this page's redirect
  // below must not fire for that same flip (see below).
  const submittedLogin = useRef(false);

  useEffect(() => {
    // Redirect ONLY when the user arrives here already authenticated
    // (e.g. back-button to /login). After a fresh submit on this page,
    // AuthContext.login() has already pushed the role portal — pushing
    // '/' here races that navigation and aborts its component fetch
    // ("Abort fetching component for route: '/portals/ecta'"), before
    // '/' bounces straight back to the same portal via index.tsx.
    if (isAuthenticated && !submittedLogin.current) {
      router.push('/');
    }
  }, [isAuthenticated, router]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    submittedLogin.current = true;

    if (rememberMe) {
      localStorage.setItem('rememberedUsername', username);
    } else {
      localStorage.removeItem('rememberedUsername');
    }

    try {
      await login(username, password);
    } catch (err: any) {
      setError(err.message || 'Invalid username or password');
      setLoading(false);
    }
  };

  return (
    <Box
      sx={{
        minHeight: '100vh',
        display: 'flex',
        background: '#f7f3eb',
        position: 'relative',
        overflow: 'hidden',
      }}
    >
      <Box
        sx={{
          position: 'absolute',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          opacity: 0.025,
          backgroundImage: `repeating-linear-gradient(45deg, #000 0, #000 1px, transparent 0, transparent 50%)`,
          backgroundSize: '10px 10px',
        }}
      />

      <Box
        sx={{
          position: 'absolute',
          top: '-20%',
          right: '-10%',
          width: '600px',
          height: '600px',
          borderRadius: '50%',
          background: 'radial-gradient(circle, rgba(155, 48, 183, 0.15) 0%, transparent 70%)',
          filter: 'blur(60px)',
        }}
      />
      <Box
        sx={{
          position: 'absolute',
          bottom: '-20%',
          left: '-10%',
          width: '500px',
          height: '500px',
          borderRadius: '50%',
          background: 'radial-gradient(circle, rgba(255, 215, 0, 0.15) 0%, transparent 70%)',
          filter: 'blur(60px)',
        }}
      />

      <Container
        maxWidth="xl"
        sx={{
          position: 'relative',
          zIndex: 1,
          py: { xs: 0, lg: 2 },
          px: { xs: 0, sm: 1, md: 2, lg: 3 },
          overflow: 'hidden',
          width: '100%',
          maxWidth: { xs: '100vw', sm: '100%' },
        }}
      >
        <Grid
          container
          spacing={0}
          alignItems="stretch"
          sx={{ minHeight: { xs: '100vh', lg: 'calc(100vh - 32px)' }, width: '100%', margin: 0 }}
        >
          
          {/* Left Side - Hero Section */}
          <Grid 
            item 
            xs={12}
            lg={8}
            sx={{ 
              display: { xs: 'none', lg: 'flex' },
              alignItems: 'center', 
              py: { lg: 8, xl: 10 },
              px: { lg: 7, xl: 10 },
              position: 'relative',
              overflow: 'hidden',
              borderRadius: { lg: 4 },
              background: 'linear-gradient(135deg, #24132f 0%, #3b1e4b 52%, #592b65 100%)',
              boxShadow: '0 24px 70px rgba(37, 19, 47, 0.2)',
            }}
          >
            <Fade in={mounted} timeout={1000}>
              <Box sx={{ width: '100%', maxWidth: 1000, position: 'relative', zIndex: 1 }}>
                
                <Stack direction="row" alignItems="center" spacing={2.5} mb={{ lg: 4, xl: 5 }}>
                  <Box
                    sx={{
                      width: { lg: 68, xl: 76 },
                      height: { lg: 68, xl: 76 },
                      borderRadius: 3,
                      background: 'linear-gradient(135deg, #9b30b7 0%, #7a2596 100%)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      boxShadow: '0 12px 30px rgba(9, 4, 12, 0.3)',
                    }}
                  >
                    <Coffee sx={{ fontSize: { lg: 38, xl: 42 }, color: '#FFD700' }} />
                  </Box>
                  <Box>
                    <Typography 
                      variant="h5"
                      fontWeight="700" 
                      sx={{ 
                        color: '#fff',
                        letterSpacing: '-0.6px',
                        lineHeight: 1.12,
                        fontSize: { lg: '1.5rem', xl: '1.8rem' },
                      }}
                    >
                      Ethiopian Coffee Export
                    </Typography>
                    <Typography 
                      variant="h5"
                      fontWeight="700" 
                      sx={{ 
                        color: '#f4c95d',
                        letterSpacing: '-0.5px',
                        fontSize: { lg: '1.35rem', xl: '1.6rem' },
                      }}
                    >
                      Consortium Blockchain
                    </Typography>
                  </Box>
                </Stack>

                <Typography 
                  variant="h2"
                  fontWeight="700" 
                  sx={{ 
                    mb: { lg: 2.5, xl: 3 },
                    color: '#fff',
                    letterSpacing: '-2.2px',
                    lineHeight: 1.04,
                    fontSize: { lg: '3.1rem', xl: '3.8rem' },
                    maxWidth: 1000,
                  }}
                >
                  Transforming Coffee Export
                  <br />
                  <span style={{ color: '#f4c95d' }}>Through Blockchain</span>
                </Typography>

                <Typography 
                  variant="h6"
                  sx={{ 
                    color: 'rgba(255,255,255,0.78)',
                    fontWeight: 400,
                    lineHeight: 1.65,
                    maxWidth: 720,
                    fontSize: { lg: '1.15rem', xl: '1.3rem' },
                  }}
                >
                  A unified digital ecosystem connecting all stakeholders with transparent, 
                  compliant, and efficient coffee trade operations.
                </Typography>

                <Box sx={{ mt: { lg: 5, xl: 7 }, width: 76, height: 4, borderRadius: 4, background: '#f4c95d' }} />

              </Box>
            </Fade>
          </Grid>

          {/* Right Side - Login Form */}
          <Grid 
            item 
            xs={12}
            lg={4}
            sx={{ 
              display: 'flex', 
              alignItems: 'center',
              justifyContent: 'center',
              background: { xs: '#fff', lg: 'transparent' },
              py: { xs: 3, sm: 4, lg: 3 },
              px: { xs: 1.5, sm: 2, lg: 3 },
              minHeight: { xs: '100vh', lg: 'auto' },
            }}
          >
            <Zoom in={mounted} timeout={1000}>
              <Paper
                elevation={0}
                sx={{
                  width: '100%',
                  maxWidth: 390,
                  px: { xs: 2.5, sm: 3.5 },
                  py: { xs: 2.5, sm: 3.5 },
                  borderRadius: 4,
                  border: '1px solid rgba(75, 43, 87, 0.09)',
                  boxShadow: { xs: 'none', lg: '0 22px 65px rgba(42, 24, 50, 0.09)' },
                  backgroundColor: '#fff',
                }}
              >
                
                {/* Mobile Logo Header - Only visible on small screens */}
                <Box 
                  sx={{ 
                    display: { xs: 'block', lg: 'none' }, 
                    mb: 2.5,
                    textAlign: 'center'
                  }}
                >
                  <Stack direction="row" alignItems="center" justifyContent="center" spacing={1.5} mb={1.5}>
                    <Box
                      sx={{
                        width: 44,
                        height: 44,
                        borderRadius: 2,
                        background: 'linear-gradient(135deg, #9b30b7 0%, #7a2596 100%)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        boxShadow: '0 8px 24px rgba(155, 48, 183, 0.3)',
                      }}
                    >
                      <Coffee sx={{ fontSize: 28, color: '#FFD700' }} />
                    </Box>
                    <Box sx={{ textAlign: 'left' }}>
                      <Typography 
                        variant="subtitle1"
                        fontWeight="700" 
                        sx={{ 
                          color: '#1a1a1a',
                          letterSpacing: '-0.3px',
                          lineHeight: 1.15,
                          fontSize: '1rem',
                        }}
                      >
                        Ethiopian Coffee Export
                      </Typography>
                      <Typography 
                        variant="subtitle1"
                        fontWeight="700" 
                        sx={{ 
                          color: '#9b30b7',
                          letterSpacing: '-0.3px',
                          lineHeight: 1.15,
                          fontSize: '0.95rem',
                        }}
                      >
                        Consortium Blockchain
                      </Typography>
                    </Box>
                  </Stack>
                  <Typography 
                    variant="body2" 
                    sx={{ 
                      color: '#616161',
                      maxWidth: '400px',
                      mx: 'auto'
                    }}
                  >
                    Transforming coffee export through blockchain technology
                  </Typography>
                </Box>
                
                <Box mb={2.25} textAlign="center">
                  <Box
                    sx={{
                      width: 42,
                      height: 42,
                      borderRadius: 2,
                      background: 'linear-gradient(135deg, #9b30b7 0%, #7a2596 100%)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      mb: 1.25,
                      boxShadow: '0 8px 16px rgba(155, 48, 183, 0.25)',
                      margin: '0 auto',
                    }}
                  >
                    <Lock sx={{ color: '#FFD700', fontSize: 21 }} />
                  </Box>
                  <Typography 
                    variant="h6"
                    fontWeight="700" 
                    gutterBottom
                    sx={{ color: '#1a1a1a', mb: 0.5 }}
                  >
                    Login
                  </Typography>
                  <Typography 
                    variant="body2" 
                    sx={{ color: '#616161', fontSize: '0.84rem' }}
                  >
                    Sign in to access your organization portal
                  </Typography>
                </Box>

                {error && (
                  <Fade in={!!error}>
                    <Alert
                      severity="error"
                      sx={{
                        mb: 2,
                        borderRadius: 2,
                        border: '1px solid',
                        borderColor: alpha(theme.palette.error.main, 0.3),
                      }}
                    >
                      {error}
                    </Alert>
                  </Fade>
                )}

                <form onSubmit={handleSubmit}>
                  <Stack spacing={1.5}>
                    
                    <Box>
                      <Typography 
                        variant="body2" 
                        fontWeight="600" 
                        gutterBottom
                        sx={{ color: '#1a1a1a', mb: 0.5, fontSize: '0.84rem' }}
                      >
                        Username
                      </Typography>
                      <TextField
                        fullWidth
                        value={username}
                        onChange={(e) => setUsername(e.target.value)}
                        required
                        autoFocus
                        placeholder="Enter your username"
                        size="small"
                        InputProps={{
                          startAdornment: (
                            <InputAdornment position="start">
                              <Person sx={{ color: '#9e9e9e', fontSize: { xs: 20, sm: 24 } }} />
                            </InputAdornment>
                          ),
                        }}
                        sx={{
                          '& .MuiOutlinedInput-root': {
                            borderRadius: 2,
                            backgroundColor: '#f5f5f5',
                            transition: 'all 0.2s ease',
                            fontSize: { xs: '16px', sm: '0.9rem' },
                            '& fieldset': {
                              borderColor: 'transparent',
                            },
                            '&:hover': {
                              backgroundColor: '#eeeeee',
                              '& fieldset': {
                                borderColor: 'transparent',
                              },
                            },
                            '&.Mui-focused': {
                              backgroundColor: 'white',
                              boxShadow: `0 0 0 3px ${alpha('#9b30b7', 0.1)}`,
                              '& fieldset': {
                                borderColor: '#9b30b7',
                                borderWidth: '2px',
                              },
                            },
                          },
                        }}
                      />
                    </Box>

                    <Box>
                      <Typography 
                        variant="body2" 
                        fontWeight="600" 
                        gutterBottom
                        sx={{ color: '#1a1a1a', mb: 0.5, fontSize: '0.84rem' }}
                      >
                        Password
                      </Typography>
                      <TextField
                        fullWidth
                        type={showPassword ? 'text' : 'password'}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        required
                        size="small"
                        placeholder="Enter your password"
                        InputProps={{
                          startAdornment: (
                            <InputAdornment position="start">
                              <Lock sx={{ color: '#9e9e9e', fontSize: { xs: 20, sm: 24 } }} />
                            </InputAdornment>
                          ),
                          endAdornment: (
                            <InputAdornment position="end">
                              <IconButton
                                onClick={() => setShowPassword(!showPassword)}
                                edge="end"
                                size="small"
                                sx={{ color: '#9e9e9e' }}
                              >
                                {showPassword ? <VisibilityOff /> : <Visibility />}
                              </IconButton>
                            </InputAdornment>
                          ),
                        }}
                        sx={{
                          '& .MuiOutlinedInput-root': {
                            borderRadius: 2,
                            backgroundColor: '#f5f5f5',
                            transition: 'all 0.2s ease',
                            fontSize: { xs: '16px', sm: '0.9rem' },
                            '& fieldset': {
                              borderColor: 'transparent',
                            },
                            '&:hover': {
                              backgroundColor: '#eeeeee',
                              '& fieldset': {
                                borderColor: 'transparent',
                              },
                            },
                            '&.Mui-focused': {
                              backgroundColor: 'white',
                              boxShadow: `0 0 0 3px ${alpha('#9b30b7', 0.1)}`,
                              '& fieldset': {
                                borderColor: '#9b30b7',
                                borderWidth: '2px',
                              },
                            },
                          },
                        }}
                      />
                    </Box>

                    <FormControlLabel
                      sx={{ my: -0.5, ml: -0.75 }}
                      control={
                        <Checkbox
                          checked={rememberMe}
                          onChange={(e) => setRememberMe(e.target.checked)}
                          sx={{
                            color: '#bdbdbd',
                            '&.Mui-checked': {
                              color: '#9b30b7',
                            },
                          }}
                        />
                      }
                      label={
                        <Typography variant="body2" sx={{ color: '#616161' }}>
                          Remember me on this device
                        </Typography>
                      }
                    />

                    <Button
                      fullWidth
                      type="submit"
                      variant="contained"
                      size="medium"
                      disabled={loading}
                      sx={{
                        py: 1.25,
                        borderRadius: 2,
                        textTransform: 'none',
                        fontSize: '0.95rem',
                        fontWeight: 600,
                        background: 'linear-gradient(135deg, #9b30b7 0%, #7a2596 100%)',
                        boxShadow: '0 4px 12px rgba(155, 48, 183, 0.3)',
                        transition: 'all 0.2s ease',
                        '&:hover': {
                          background: 'linear-gradient(135deg, #7a2596 0%, #6d1f8a 100%)',
                          boxShadow: '0 6px 16px rgba(155, 48, 183, 0.4)',
                          transform: 'translateY(-1px)',
                        },
                        '&:active': {
                          transform: 'translateY(0px)',
                        },
                        '&:disabled': {
                          background: 'linear-gradient(135deg, #9b30b7 0%, #7a2596 100%)',
                          opacity: 0.6,
                        },
                      }}
                    >
                      {loading ? (
                        <CircularProgress size={24} sx={{ color: 'white' }} />
                      ) : (
                        'Sign In'
                      )}
                    </Button>
                  </Stack>
                </form>

                <Divider sx={{ my: 2 }}>
                  <Chip
                    label="New Exporter"
                    size="small"
                    sx={{
                      fontWeight: 600,
                      fontSize: { xs: '0.75rem', sm: '0.8125rem' },
                      backgroundColor: alpha('#FFD700', 0.15),
                      color: '#9b30b7',
                      border: `1px solid ${alpha('#FFD700', 0.3)}`,
                    }}
                  />
                </Divider>

                <Button
                  fullWidth
                  variant="outlined"
                  size="medium"
                  onClick={() => router.push('/register-exporter')}
                  startIcon={<Coffee />}
                  sx={{
                    py: 1.15,
                    borderRadius: 2,
                    textTransform: 'none',
                    fontSize: '0.9rem',
                    fontWeight: 600,
                    borderColor: '#FFD700',
                    color: '#9b30b7',
                    borderWidth: 2,
                    transition: 'all 0.2s ease',
                    '&:hover': {
                      borderWidth: 2,
                      borderColor: '#FFD700',
                      backgroundColor: alpha('#FFD700', 0.08),
                      transform: 'translateY(-1px)',
                    },
                  }}
                >
                  Register as Coffee Exporter
                </Button>

                <Typography
                  variant="caption"
                  display="block"
                  textAlign="center"
                  sx={{ color: '#9e9e9e', mt: 2, fontSize: '0.7rem' }}
                >
                  © 2026 Ethiopian Coffee Export Consortium
                </Typography>

              </Paper>
            </Zoom>
          </Grid>

        </Grid>
      </Container>
    </Box>
  );
};

export default ProfessionalLoginPage;
