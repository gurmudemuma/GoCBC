import React from 'react';
import { useRouter } from 'next/router';
import Head from 'next/head';
import { Box, Container, Typography, Button, Paper } from '@mui/material';
import { Home, Refresh } from '@mui/icons-material';

export default function Custom500() {
  const router = useRouter();

  return (
    <>
      <Head>
        <title>500 - Server Error | CECBS</title>
      </Head>
      <Box
        sx={{
          minHeight: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: 'linear-gradient(135deg, #9b30b7 0%, #FFD700 100%)',
          p: 2,
        }}
      >
        <Container maxWidth="sm">
          <Paper
            elevation={8}
            sx={{
              p: { xs: 3, sm: 5 },
              textAlign: 'center',
              borderRadius: 3,
            }}
          >
            <Typography
              variant="h1"
              sx={{
                fontSize: { xs: '4rem', sm: '6rem' },
                fontWeight: 700,
                color: '#9b30b7',
                mb: 2,
              }}
            >
              500
            </Typography>
            <Typography
              variant="h4"
              sx={{
                mb: 2,
                fontWeight: 600,
                color: '#000000',
              }}
            >
              Server Error
            </Typography>
            <Typography
              variant="body1"
              sx={{
                mb: 4,
                color: '#666666',
              }}
            >
              Something went wrong on our end. We're working to fix the issue. Please try again later.
            </Typography>
            <Box sx={{ display: 'flex', gap: 2, justifyContent: 'center', flexWrap: 'wrap' }}>
              <Button
                variant="contained"
                startIcon={<Refresh />}
                onClick={() => router.reload()}
                sx={{
                  background: 'linear-gradient(135deg, #9b30b7 0%, #9b30b7 100%)',
                  color: '#ffffff',
                  px: 3,
                  py: 1.5,
                  '&:hover': {
                    background: 'linear-gradient(135deg, #7a2592 0%, #7a2592 100%)',
                  },
                }}
              >
                Retry
              </Button>
              <Button
                variant="outlined"
                startIcon={<Home />}
                onClick={() => router.push('/')}
                sx={{
                  borderColor: '#9b30b7',
                  color: '#9b30b7',
                  px: 3,
                  py: 1.5,
                  '&:hover': {
                    borderColor: '#7a2592',
                    backgroundColor: 'rgba(155, 48, 183, 0.05)',
                  },
                }}
              >
                Home
              </Button>
            </Box>
          </Paper>
        </Container>
      </Box>
    </>
  );
}
