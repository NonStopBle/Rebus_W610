#pragma once
/* UDP server access control of Socket A: see udpacl.c */
#define ACL_MAX 10
#define ACL_TXT 200                 /* "S,S," + 10 addresses of up to 15 characters and a comma = 166 */
struct aclc {                       /* one client */
    u32 ip;                         /* address in network order (the bytes as in memory), 0 = free */
    u32 t, rx, tx;                  /* time of the last datagram + 1, bytes received and sent */
    u16 port;                       /* its source port (network order), 0 = not heard yet */
    u8 rev;                         /* Specify: left or kicked, silent until the next restart or save */
};
struct acl {
    u8 mode, reply, ok;             /* mode 0 Auto / 1 Specify; reply 0 source port / 1 this device's port; ok = a setting was read */
    u16 dport;                      /* this device's port, network order */
    u32 kseq;                       /* last KICK sequence */
    struct aclc c[ACL_MAX];
    char txt[ACL_TXT];              /* the setting text the table was made from */
};
void acl_set(struct acl *a, const char *txt, u16 dport);
int acl_rx(struct acl *a, u32 ip, u16 port, const u8 *buf, int len, u32 now);
int acl_targets(const struct acl *a, u32 *ip, u16 *port);
void acl_sent(struct acl *a, u32 ip, int len);
void acl_kick(struct acl *a, u32 v);
