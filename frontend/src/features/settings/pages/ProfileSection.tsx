import { useState, useEffect, useRef } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ProfileService } from '../services/ProfileService';
import { UserProfile } from '../../../types/api';
import { useToast } from '../../../context/ToastContext';
import { apiErrorMessage } from '../../../api/error';
import { useAuth } from '../../auth';
import LoadingSpinner from '../../../components/LoadingSpinner';
import { queryClient } from '../../../api/queryClient';
import { profileQuery, queryKeys } from '../../../api/queries';
export default function ProfileSection() {
  const { showToast } = useToast();
  const { updateUser } = useAuth();
  const [profileName, setProfileName] = useState('');
  const initializedProfileId = useRef<number | null>(null);
  const profileResult = useQuery(profileQuery());
  const profile = profileResult.data ?? null;
  const updateProfile = useMutation({
    mutationFn: ProfileService.updateProfile,
    onSuccess: (profile) => queryClient.setQueryData<UserProfile>(queryKeys.profile, profile),
  });

  useEffect(() => {
    if (!profile || initializedProfileId.current === profile.id) return;
    initializedProfileId.current = profile.id;
    setProfileName(profile.name || '');
  }, [profile]);

  const isDirty = profile ? profileName !== (profile.name || '') : false;

  const handleSaveProfile = async () => {
    try {
      const res = await updateProfile.mutateAsync({
        name: profileName,
        currency: profile?.currency ?? null,
        locale: profile?.locale ?? null,
      });
      updateUser({ name: res.name, currency: res.currency, locale: res.locale });
      showToast('Profile updated', 'success');
    } catch (err) {
      showToast('Failed to update profile', 'error', apiErrorMessage(err));
    }
  };
  if (profileResult.isLoading) return <LoadingSpinner centered />;
  if (profileResult.isError || !profile) return <div className="alert alert-error">Failed to load profile. <button className="btn btn-secondary btn-sm" onClick={() => void profileResult.refetch()}>Retry</button></div>;

  return (
    <section className="settings-card">
      <form onSubmit={(e) => { e.preventDefault(); void handleSaveProfile(); }}>
        <h2 className="settings-card-title">User Profile</h2>
        <div className="form-group">
          <label>Email Address</label>
          <input type="email" className="form-control" value={profile?.email || ''} disabled autoComplete="username" />
        </div>
        <div className="form-group">
          <label>Full Name</label>
          <input type="text" className="form-control" value={profileName} onChange={e => setProfileName(e.target.value)} placeholder="Enter your name" />
        </div>

        <div className="settings-actions" style={{ marginTop: '2rem' }}>
          <button type="button" className="btn btn-secondary" onClick={() => setProfileName(profile.name || '')} disabled={!isDirty || updateProfile.isPending}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={!isDirty || updateProfile.isPending}>
            {updateProfile.isPending ? 'Saving...' : 'Save'}
          </button>
        </div>
      </form>
    </section>
  );
}
