/* 배포 연결 설정
   anon 키는 브라우저에 공개되는 공개 키이고, 실제 접근은 Supabase의 RLS 정책이 통제합니다.
   다른 프로젝트로 옮길 때는 이 값만 바꾸면 됩니다. */
window.ANALO_CONFIG = {
  url: 'https://zpnfgitdyxcmtpnoqwdy.supabase.co',
  key: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InpwbmZnaXRkeXhjbXRwbm9xd2R5Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTY5NTc3NzYsImV4cCI6MjExMjUzMzc3Nn0.uFi9w5WSLPYwb5Zn8JUOcuC9cT3LDMLKL2afGhiW8xY',
  /* 송장 등록 및 발송처리 API(analo-sync). 네이버·카페24 발송처리는 이 서버가 한다. */
  syncUrl: 'https://sync.analo.kr',
  batch: ''
};
