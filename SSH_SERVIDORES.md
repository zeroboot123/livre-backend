# SSH — Servidores

Configuração permanente de acesso SSH administrativo via autenticação por chave para as VPS do projeto.

## Aliases configurados

| Alias | HostName | User | Porta | IdentityFile |
|---|---|---|---|---|
| `contabo` | 173.212.200.95 | root | 22 | `C:\Users\Anderson\.ssh\vps_contabo_aapanel` |
| `livrebackend` | 62.171.185.9 | root | 22 | `C:\Users\Anderson\.ssh\livre_backend_key` |

Aliases legados mantidos (preservados):

| Alias | HostName | User | Porta | IdentityFile |
|---|---|---|---|---|
| `gpdv-vps` | 173.212.200.95 | deploy | 22 | `C:\Users\Anderson\.ssh\vps_contabo_aapanel` |
| `livrebackend-easypanel` | 62.171.185.9 | adminvps | 22 | `C:\Users\Anderson\.ssh\vps_contabo` |

## Servidores

### Contabo (EasyPanel)

- IP: `173.212.200.95`
- Usuário: `root`
- Porta: `22`
- Chave: `C:\Users\Anderson\.ssh\vps_contabo_aapanel`

### Livre Backend (EasyPanel)

- IP: `62.171.185.9`
- Usuário: `root`
- Porta: `22`
- Chave: `C:\Users\Anderson\.ssh\livre_backend_key`

## Como testar conexões

```bash
ssh contabo "id"
ssh livrebackend "id"
```

O resultado esperado é a saída confirmando `uid=0(root)`.

## Como adicionar novas VPS

1. Gerar nova identidade dedicada:

```bash
ssh-keygen -t ed25519 -f C:\Users\Anderson\.ssh\vps_<nome> -C "<identificador>"
```

2. Adicionar a chave ao ssh-agent:

```bash
ssh-add C:\Users\Anderson\.ssh\vps_<nome>
```

3. Copiar a chave pública para o servidor:

```bash
ssh-copy-id root@<ip_da_vps>
```

4. Adicionar bloco correspondente em `C:\Users\Anderson\.ssh\config`:

```ssh
Host <alias>
    HostName <ip_da_vps>
    User root
    Port 22
    IdentityFile ~/.ssh/vps_<nome>
    IdentitiesOnly yes
```

## Como revogar uma chave

1. Remover do ssh-agent:

```bash
ssh-add -d C:\Users\Anderson\.ssh\vps_<nome>
```

2. Remover do servidor (substituir `<fingerprint>` pelo fingerprint da chave):

```bash
ssh root@<ip_da_vps> "sed -i '/<fingerprint>/d' /root/.ssh/authorized_keys"
```

## SSH Agent

- Serviço no Windows: `ssh-agent`, iniciado automaticamente (`Automatic`).
- Verificar chaves carregadas:

```bash
ssh-add -l
```

- Adicionar chave:

```bash
ssh-add C:\Users\Anderson\.ssh\<chave>
```

## Observações de segurança

- Nunca registrar senhas, tokens ou conteúdo de chaves privadas neste documento.
- A autenticação por senha deve permanecer desativada apenas após validação das chaves.
- O acesso root deve ser utilizado apenas com autorização explícita para operações de produção.
