<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { Button, Card, InputText, Message, Password } from 'primevue';
import Tooltip from 'primevue/tooltip';
import { useRouter } from 'vue-router';
import { useToast } from 'primevue/usetoast';
import { I18nUtils } from 'easytier-frontend-lib';
import { useI18n } from 'vue-i18n';
import Icon from '../assets/easytier.png';
import { getApiBase } from '../modules/api-host';
import ApiClient, { type Credential, type RegisterData } from '../modules/api';
import { applyThemeMode, storedThemeMode, type ThemeMode } from '../modules/theme';

const vTooltip = Tooltip;
const { t } = useI18n();

defineProps<{
    isRegistering: boolean;
}>();

const api = computed<ApiClient>(() => new ApiClient(getApiBase()));
const router = useRouter();
const toast = useToast();

const themeMode = ref<ThemeMode>(storedThemeMode());
const themeCycle: Array<{ mode: ThemeMode; icon: string }> = [
    { mode: 'system', icon: 'pi pi-desktop' },
    { mode: 'light', icon: 'pi pi-sun' },
    { mode: 'dark', icon: 'pi pi-moon' },
];
const themeIcon = computed(() => themeCycle.find((entry) => entry.mode === themeMode.value)?.icon ?? 'pi pi-desktop');
const cycleThemeMode = () => {
    const index = themeCycle.findIndex((entry) => entry.mode === themeMode.value);
    const next = themeCycle[(index + 1) % themeCycle.length].mode;
    themeMode.value = next;
    applyThemeMode(next);
};

const username = ref('');
const password = ref('');
const registerUsername = ref('');
const registerPassword = ref('');
const captcha = ref('');
const captchaNonce = ref(Date.now());
const submitting = ref(false);

const captchaSrc = computed(() => `${api.value.captcha_url()}?t=${captchaNonce.value}`);
const refreshCaptcha = () => {
    captchaNonce.value = Date.now();
};

const oidcEnabled = ref(false);
const registrationEnabled = ref(true);

const loadPublicConfig = async () => {
    try {
        const info = await api.value.get_public_info();
        registrationEnabled.value = info.registration_enabled;
        oidcEnabled.value = info.oidc_enabled;
    } catch {
        // Older backend without /api/v1/public-info: keep legacy OIDC check.
        oidcEnabled.value = (await api.value.getOidcConfig()).enabled;
        registrationEnabled.value = true;
    }
};

const onSubmit = async () => {
    submitting.value = true;
    try {
        const credential: Credential = { username: username.value, password: password.value };
        const ret = await api.value.login(credential);
        if (ret.success) {
            router.push({ name: 'dashboard' });
        } else {
            toast.add({ severity: 'error', summary: 'Login Failed', detail: ret.message, life: 2500 });
        }
    } finally {
        submitting.value = false;
    }
};

const onRegister = async () => {
    if (!registrationEnabled.value) return;
    submitting.value = true;
    try {
        const credential: Credential = { username: registerUsername.value, password: registerPassword.value };
        const registerReq: RegisterData = { credentials: credential, captcha: captcha.value };
        const ret = await api.value.register(registerReq);
        if (ret.success) {
            toast.add({ severity: 'success', summary: 'Register Success', detail: ret.message, life: 2000 });
            router.push({ name: 'login' });
        } else {
            refreshCaptcha();
            toast.add({ severity: 'error', summary: 'Register Failed', detail: ret.message, life: 2500 });
        }
    } finally {
        submitting.value = false;
    }
};

const onSsoLogin = () => {
    window.location.href = api.value.oidcLoginUrl();
};

onMounted(async () => {
    await loadPublicConfig();
});
</script>

<template>
    <div class="web-console auth-shell">
        <div class="auth-utility-bar">
            <Button
                :icon="themeIcon"
                text
                rounded
                severity="secondary"
                :aria-label="t('web.console.theme_mode')"
                v-tooltip.bottom="t('web.console.theme_mode')"
                @click="cycleThemeMode"
            />
            <Button
                icon="pi pi-language"
                text
                rounded
                severity="secondary"
                :aria-label="t('web.main.language')"
                v-tooltip.bottom="t('web.main.language')"
                @click="I18nUtils.toggleLanguage"
            />
        </div>

        <div class="auth-container">
            <Card class="auth-card">
                <template #header>
                    <div class="auth-header">
                        <div class="auth-brand">
                            <img :src="Icon" alt="" />
                            <div>
                                <div class="auth-brand-name">EasyTier</div>
                                <div class="brand-caption">{{ t('web.console.console') }}</div>
                            </div>
                        </div>
                        <h1 class="auth-title">
                            {{ isRegistering ? t('web.login.register') : t('web.login.login') }}
                        </h1>
                        <p class="auth-subtitle">
                            {{ isRegistering ? t('web.login.register_subtitle') : t('web.login.subtitle') }}
                        </p>
                    </div>
                </template>
                <template #content>
                    <form v-if="!isRegistering" @submit.prevent="onSubmit" class="auth-form">
                        <div class="auth-field">
                            <label for="username">{{ t('web.login.username') }}</label>
                            <InputText
                                id="username"
                                v-model="username"
                                required
                                autocomplete="username"
                                class="w-full"
                            />
                        </div>
                        <div class="auth-field">
                            <label for="password">{{ t('web.login.password') }}</label>
                            <Password
                                inputId="password"
                                v-model="password"
                                required
                                toggleMask
                                :feedback="false"
                                fluid
                                inputClass="w-full"
                                :inputProps="{ autocomplete: 'current-password' }"
                            />
                        </div>
                        <div class="auth-actions">
                            <Button
                                :label="t('web.login.login')"
                                type="submit"
                                class="w-full"
                                :loading="submitting"
                            />
                            <Button
                                v-if="oidcEnabled"
                                :label="t('web.login.sso_login')"
                                type="button"
                                class="w-full"
                                severity="secondary"
                                outlined
                                icon="pi pi-shield"
                                @click="onSsoLogin"
                            />
                            <Button
                                v-if="registrationEnabled"
                                :label="t('web.login.register')"
                                type="button"
                                class="w-full"
                                severity="secondary"
                                text
                                @click="$router.replace({ name: 'register' })"
                            />
                        </div>
                    </form>

                    <div v-else-if="!registrationEnabled" class="auth-form">
                        <Message severity="info" :closable="false">
                            {{ t('web.login.registration_disabled') }}
                        </Message>
                        <Button
                            :label="t('web.login.back_to_login')"
                            type="button"
                            class="w-full"
                            severity="secondary"
                            outlined
                            @click="$router.replace({ name: 'login' })"
                        />
                    </div>

                    <form v-else @submit.prevent="onRegister" class="auth-form">
                        <div class="auth-field">
                            <label for="register-username">{{ t('web.login.username') }}</label>
                            <InputText
                                id="register-username"
                                v-model="registerUsername"
                                required
                                autocomplete="username"
                                class="w-full"
                            />
                        </div>
                        <div class="auth-field">
                            <label for="register-password">{{ t('web.login.password') }}</label>
                            <Password
                                inputId="register-password"
                                v-model="registerPassword"
                                required
                                toggleMask
                                :feedback="false"
                                fluid
                                inputClass="w-full"
                                :inputProps="{ autocomplete: 'new-password' }"
                            />
                        </div>
                        <div class="auth-field">
                            <label for="captcha">{{ t('web.login.captcha') }}</label>
                            <div class="auth-captcha-row">
                                <InputText id="captcha" v-model="captcha" required class="flex-1" autocomplete="off" />
                                <button
                                    type="button"
                                    class="auth-captcha-button"
                                    :aria-label="t('web.login.refresh_captcha')"
                                    v-tooltip.top="t('web.login.refresh_captcha')"
                                    @click="refreshCaptcha"
                                >
                                    <img :src="captchaSrc" :alt="t('web.login.captcha')" />
                                </button>
                            </div>
                        </div>
                        <div class="auth-actions">
                            <Button
                                :label="t('web.login.register')"
                                type="submit"
                                class="w-full"
                                :loading="submitting"
                            />
                            <Button
                                :label="t('web.login.back_to_login')"
                                type="button"
                                class="w-full"
                                severity="secondary"
                                text
                                @click="$router.replace({ name: 'login' })"
                            />
                        </div>
                    </form>
                </template>
            </Card>

            <RouterLink :to="{ name: 'publicDownloads' }" class="auth-downloads-card">
                <div class="auth-downloads-icon">
                    <i class="pi pi-download" aria-hidden="true"></i>
                </div>
                <div class="min-w-0 flex-1">
                    <div class="auth-downloads-title">{{ t('web.login.downloads_cta') }}</div>
                    <div class="auth-downloads-hint">{{ t('web.login.downloads_hint') }}</div>
                </div>
                <i class="pi pi-arrow-right auth-downloads-arrow" aria-hidden="true"></i>
            </RouterLink>
        </div>
    </div>
</template>
