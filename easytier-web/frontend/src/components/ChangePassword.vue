<script lang="ts" setup>
import { computed, inject, ref } from 'vue';
import { Card, Password, Button, useToast } from 'primevue';
import { useRouter } from 'vue-router';
import ApiClient from '../modules/api';

const dialogRef = inject<any>('dialogRef');
const router = useRouter();
const toast = useToast();

const api = computed<ApiClient>(() => dialogRef.value.data.api);
const onPasswordChanged = computed<(() => void) | undefined>(() => dialogRef.value.data?.onPasswordChanged);

const password = ref('');
const submitting = ref(false);

const changePassword = async () => {
    if (!password.value || submitting.value) return;
    submitting.value = true;
    try {
        await api.value.change_password(password.value);
        dialogRef.value.close({ changed: true });
        if (onPasswordChanged.value) {
            onPasswordChanged.value();
        } else {
            router.push({ name: 'login' });
        }
    } catch (e: any) {
        toast.add({
            severity: 'error',
            summary: 'Change Password',
            detail: e?.response?.data?.message ?? String(e),
            life: 4000,
        });
    } finally {
        submitting.value = false;
    }
}
</script>

<template>
    <div class="flex items-center justify-center">
        <Card class="w-full max-w-md p-6">
            <template #header>
                <h2 class="text-2xl font-semibold text-center">Change Password
                </h2>
            </template>
            <template #content>
                <form @submit.prevent="changePassword" class="flex flex-col space-y-4">
                    <Password v-model="password" placeholder="New Password" :feedback="false" toggleMask fluid inputClass="w-full" />
                    <Button type="submit" label="Ok" :loading="submitting" :disabled="!password" />
                </form>
            </template>
        </Card>
    </div>
</template>